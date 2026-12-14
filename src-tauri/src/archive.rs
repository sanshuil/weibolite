//! 本地持久化归档引擎：
//! - 私信 / 群聊消息按会话归档（防撤回留底 + 窗口消失型/状态型双检测）
//! - 群主与特别关注成员未读计数统计
//! - 本地聊天记录多维检索（正文关键词 / 发送者昵称 / 日期范围 / 仅群主 / 仅已撤回）
//! - 微博动态快照缓存（防秒删兜底 + 编辑历史对比）

use crate::webdm::{ChatItem, ChatMessage};
use crate::jike::JikePostItem;
use crate::weibo::{WeiboEditVersion, WeiboItem};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

const MAX_MESSAGES_PER_CHAT: usize = 5000;
const MAX_WEIBO_SNAPSHOTS: usize = 2000;
const MAX_JIKE_SNAPSHOTS: usize = 2000;

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn parse_msg_id(id: &str) -> Option<u128> {
    id.trim().parse::<u128>().ok().filter(|v| *v > 0)
}

/// 原子写 JSON 文件，防止进程异常退出损坏存档
fn write_json_atomic<T: Serialize>(path: &Path, data: &T) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建归档目录失败：{e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec(data).map_err(|e| format!("序列化归档失败：{e}"))?;
    std::fs::write(&tmp, bytes).map_err(|e| format!("写入临时归档失败：{e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("替换归档文件失败：{e}"))?;
    Ok(())
}

/// 把可能包含 HTML 标签和多余空白的微博正文归一化，用于判断是否发生实质编辑
fn normalize_weibo_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => {
                if !ch.is_whitespace() {
                    out.push(ch);
                }
            }
            _ => {}
        }
    }
    out
}

/// 解析消息创建时间为 unix 秒时间戳（兼容群聊秒级时间戳与单聊英文日期串）
fn message_unix_secs(created_at: &str) -> Option<i64> {
    let s = created_at.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(n) = s.parse::<i64>() {
        // 兼容毫秒时间戳
        return Some(if n > 10_000_000_000 { n / 1000 } else { n });
    }
    // 解析常见微博时间串："Mon Dec 07 15:20:10 +0800 2026"
    let parts: Vec<&str> = s.split_whitespace().collect();
    if parts.len() == 6 {
        let month = match parts[1] {
            "Jan" => 1,
            "Feb" => 2,
            "Mar" => 3,
            "Apr" => 4,
            "May" => 5,
            "Jun" => 6,
            "Jul" => 7,
            "Aug" => 8,
            "Sep" => 9,
            "Oct" => 10,
            "Nov" => 11,
            "Dec" => 12,
            _ => return None,
        };
        let day: i64 = parts[2].parse().ok()?;
        let year: i64 = parts[5].parse().ok()?;
        let hms: Vec<&str> = parts[3].split(':').collect();
        if hms.len() != 3 {
            return None;
        }
        let hour: i64 = hms[0].parse().ok()?;
        let min: i64 = hms[1].parse().ok()?;
        let sec: i64 = hms[2].parse().ok()?;
        // 转 +0800 近似 epoch（Howard Hinnant days_from_civil 算法）
        let days = days_from_civil(year, month, day);
        let tz_offset = if parts[4] == "+0800" { 8 * 3600 } else { 0 };
        return Some(days * 86400 + hour * 3600 + min * 60 + sec - tz_offset);
    }
    None
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// 将 "YYYY-MM-DD" 转为上海时区当天 00:00:00 的 unix 秒
fn parse_date_ymd_start(ymd: &str) -> Option<i64> {
    let parts: Vec<&str> = ymd.trim().split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    let y: i64 = parts[0].parse().ok()?;
    let m: i64 = parts[1].parse().ok()?;
    let d: i64 = parts[2].parse().ok()?;
    Some(days_from_civil(y, m, d) * 86400 - 8 * 3600)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GroupOwnerMeta {
    #[serde(default)]
    pub owner_uid: String,
    #[serde(default)]
    pub owner_name: String,
    #[serde(default)]
    pub admin_uids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ArchiveMeta {
    /// 每个会话用户最后一次阅读到的最大消息 id
    #[serde(default)]
    last_read_msg_id: HashMap<String, String>,
    /// 群主与管理员信息缓存（gid -> meta）
    #[serde(default)]
    chat_owners: HashMap<String, GroupOwnerMeta>,
    /// 每个会话用户额外星标关注的成员 uid 列表
    #[serde(default)]
    watched_members: HashMap<String, Vec<String>>,
    /// 后台巡检记录的上次会话指纹（避免对无变化会话重复请求）
    #[serde(default)]
    chat_fingerprints: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ChatDiskFile {
    messages: Vec<ChatMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ArchivedWeibo {
    item: WeiboItem,
    first_seen_at: i64,
    last_seen_at: i64,
    #[serde(default)]
    deleted: bool,
    #[serde(default)]
    edit_history: Vec<WeiboEditVersion>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct JikeCacheFile {
    #[serde(default)]
    items: HashMap<String, JikePostItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct JikeCacheMeta {
    #[serde(default)]
    deleted_ids: Vec<String>,
    #[serde(default)]
    last_seen: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct WeiboCacheFile {
    items: HashMap<String, ArchivedWeibo>,
}

/// 合并一页服务端消息后的统计结果
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct MergeChatResult {
    pub messages: Vec<ChatMessage>,
    pub newly_added: usize,
    pub newly_recalled: usize,
    pub newly_owner_msgs: usize,
}

/// 聊天记录多维检索请求
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ChatSearchRequest {
    pub chat_id: String,
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub sender: String,
    /// YYYY-MM-DD（含）
    #[serde(default)]
    pub date_from: String,
    /// YYYY-MM-DD（含）
    #[serde(default)]
    pub date_to: String,
    #[serde(default)]
    pub only_owner: bool,
    #[serde(default)]
    pub only_recalled: bool,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// 归档统计信息（设置页展示）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ArchiveStats {
    pub archived_chats: usize,
    pub archived_messages: usize,
    pub recalled_messages: usize,
    pub archived_weibos: usize,
    pub edited_weibos: usize,
    #[serde(default)]
    pub archived_jikes: usize,
}

pub struct ArchiveStore {
    root_dir: PathBuf,
    meta: RwLock<ArchiveMeta>,
    chats: RwLock<HashMap<String, BTreeMap<u128, ChatMessage>>>,
    weibos: RwLock<HashMap<String, ArchivedWeibo>>,
    jikes: RwLock<HashMap<String, JikePostItem>>,
}

impl ArchiveStore {
    pub fn load(root_dir: PathBuf) -> Self {
        let meta_path = root_dir.join("meta.json");
        let meta: ArchiveMeta = std::fs::read(&meta_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();

        let weibo_path = root_dir.join("weibo_cache.json");
        let weibo_file: WeiboCacheFile = std::fs::read(&weibo_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();

        let jike_path = root_dir.join("jike_cache.json");
        let jike_file: JikeCacheFile = std::fs::read(&jike_path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();

        // 启动时懒加载或预加载已归档的聊天记录文件
        let mut chats_map: HashMap<String, BTreeMap<u128, ChatMessage>> = HashMap::new();
        let chats_dir = root_dir.join("chats");
        if let Ok(entries) = std::fs::read_dir(&chats_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if let Ok(bytes) = std::fs::read(&path) {
                    if let Ok(file) = serde_json::from_slice::<ChatDiskFile>(&bytes) {
                        let mut bt = BTreeMap::new();
                        for m in file.messages {
                            if let Some(id_num) = parse_msg_id(&m.id) {
                                bt.insert(id_num, m);
                            }
                        }
                        if !bt.is_empty() {
                            chats_map.insert(stem.to_string(), bt);
                        }
                    }
                }
            }
        }

        Self {
            root_dir,
            meta: RwLock::new(meta),
            chats: RwLock::new(chats_map),
            weibos: RwLock::new(weibo_file.items),
            jikes: RwLock::new(jike_file.items),
        }
    }

    fn save_meta(&self) {
        if let Ok(meta) = self.meta.read() {
            let _ = write_json_atomic(&self.root_dir.join("meta.json"), &*meta);
        }
    }

    fn save_chat(&self, chat_id: &str, msgs: &BTreeMap<u128, ChatMessage>) {
        // 清理 chat_id 防止路径穿越
        let safe_id: String = chat_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if safe_id.is_empty() {
            return;
        }
        let path = self.root_dir.join("chats").join(format!("{safe_id}.json"));
        let file = ChatDiskFile {
            messages: msgs.values().cloned().collect(),
        };
        let _ = write_json_atomic(&path, &file);
    }

    fn save_weibos(&self, map: &HashMap<String, ArchivedWeibo>) {
        let file = WeiboCacheFile { items: map.clone() };
        let _ = write_json_atomic(&self.root_dir.join("weibo_cache.json"), &file);
    }

    /// 判断某发送者在该会话中是否属于群主或主人星标关注成员
    fn is_vip_sender(meta: &ArchiveMeta, chat_id: &str, sender_id: &str) -> bool {
        if sender_id.is_empty() {
            return false;
        }
        if let Some(owner) = meta.chat_owners.get(chat_id) {
            if !owner.owner_uid.is_empty() && owner.owner_uid == sender_id {
                return true;
            }
        }
        if let Some(watched) = meta.watched_members.get(chat_id) {
            if watched.iter().any(|u| u == sender_id) {
                return true;
            }
        }
        false
    }

    fn is_group_owner(meta: &ArchiveMeta, chat_id: &str, sender_id: &str) -> bool {
        if sender_id.is_empty() {
            return false;
        }
        meta.chat_owners
            .get(chat_id)
            .map(|o| !o.owner_uid.is_empty() && o.owner_uid == sender_id)
            .unwrap_or(false)
    }

    /// 更新群主元数据
    pub fn update_group_owners(&self, owners: HashMap<String, GroupOwnerMeta>) {
        if owners.is_empty() {
            return;
        }
        let mut changed = false;
        if let Ok(mut meta) = self.meta.write() {
            for (gid, om) in owners {
                let entry = meta.chat_owners.entry(gid).or_default();
                if !om.owner_uid.is_empty() && entry.owner_uid != om.owner_uid {
                    entry.owner_uid = om.owner_uid;
                    changed = true;
                }
                if !om.owner_name.is_empty() && entry.owner_name != om.owner_name {
                    entry.owner_name = om.owner_name;
                    changed = true;
                }
                if !om.admin_uids.is_empty() && entry.admin_uids != om.admin_uids {
                    entry.admin_uids = om.admin_uids;
                    changed = true;
                }
            }
        }
        if changed {
            self.save_meta();
        }
    }

    /// 切换某个群内特别关注成员（享受和群主同等的单独未读气泡与筛选）
    pub fn toggle_watched_member(&self, chat_id: &str, uid: &str) -> Vec<String> {
        let uid = uid.trim();
        if chat_id.is_empty() || uid.is_empty() {
            return self.get_watched_members(chat_id);
        }
        let out = {
            let Ok(mut meta) = self.meta.write() else {
                return vec![];
            };
            let list = meta.watched_members.entry(chat_id.to_string()).or_default();
            if let Some(pos) = list.iter().position(|x| x == uid) {
                list.remove(pos);
            } else {
                list.push(uid.to_string());
            }
            list.clone()
        };
        self.save_meta();
        out
    }

    pub fn get_watched_members(&self, chat_id: &str) -> Vec<String> {
        self.meta
            .read()
            .ok()
            .and_then(|m| m.watched_members.get(chat_id).cloned())
            .unwrap_or_default()
    }

    /// 标记会话已读：把当前归档中最大 msg_id 记作已读水位线
    pub fn mark_chat_read(&self, chat_id: &str) {
        let max_id = self
            .chats
            .read()
            .ok()
            .and_then(|c| c.get(chat_id).and_then(|bt| bt.keys().next_back().copied()));
        let Some(max_id) = max_id else {
            return;
        };
        let mut changed = false;
        if let Ok(mut meta) = self.meta.write() {
            let new_val = max_id.to_string();
            let prev = meta
                .last_read_msg_id
                .get(chat_id)
                .and_then(|s| parse_msg_id(s))
                .unwrap_or(0);
            if max_id > prev {
                meta.last_read_msg_id.insert(chat_id.to_string(), new_val);
                changed = true;
            }
        }
        if changed {
            self.save_meta();
        }
    }

    /// 合并服务端拉回的一页消息，执行防撤回双检测（状态替换 + 窗口消失）与落盘
    pub fn merge_chat_messages(
        &self,
        chat_id: &str,
        mut fetched: Vec<ChatMessage>,
        is_latest_page: bool,
    ) -> MergeChatResult {
        let now = now_secs();
        let meta_snapshot = self.meta.read().map(|m| m.clone()).unwrap_or_default();
        let last_read_id = meta_snapshot
            .last_read_msg_id
            .get(chat_id)
            .and_then(|s| parse_msg_id(s))
            .unwrap_or(0);

        // 先给拉回来的消息标上 is_owner，并顺便补齐群主昵称
        let mut discovered_owner_name: Option<String> = None;
        for m in &mut fetched {
            if Self::is_group_owner(&meta_snapshot, chat_id, &m.sender_id) {
                m.is_owner = true;
                if !m.sender.is_empty() {
                    discovered_owner_name = Some(m.sender.clone());
                }
            }
        }
        if let Some(name) = discovered_owner_name {
            if let Ok(mut meta) = self.meta.write() {
                if let Some(o) = meta.chat_owners.get_mut(chat_id) {
                    if o.owner_name != name {
                        o.owner_name = name;
                    }
                }
            }
        }

        let mut fetched_ids: HashSet<u128> = HashSet::new();
        let mut min_id: Option<u128> = None;
        let mut max_id: Option<u128> = None;

        for m in &fetched {
            if let Some(id_num) = parse_msg_id(&m.id) {
                fetched_ids.insert(id_num);
                min_id = Some(min_id.map_or(id_num, |x| x.min(id_num)));
                max_id = Some(max_id.map_or(id_num, |x| x.max(id_num)));
            }
        }

        let mut newly_added = 0usize;
        let mut newly_recalled = 0usize;
        let mut newly_owner_msgs = 0usize;
        let mut dirty = false;

        let out_messages: Vec<ChatMessage> = {
            let Ok(mut chats_guard) = self.chats.write() else {
                return MergeChatResult {
                    messages: fetched,
                    newly_added: 0,
                    newly_recalled: 0,
                    newly_owner_msgs: 0,
                };
            };
            let bt = chats_guard.entry(chat_id.to_string()).or_default();

            // 1. 合并每一条服务端返回的消息
            for m in fetched.iter() {
                let Some(id_num) = parse_msg_id(&m.id) else {
                    continue;
                };
                let incoming_is_recall_shell =
                    m.recalled || m.system_kind.as_deref() == Some("recall");

                if let Some(existing) = bt.get_mut(&id_num) {
                    let existing_has_substance = existing.system_kind.is_none()
                        && (!existing.text.trim().is_empty()
                            || existing.media.as_ref().map(|v| !v.is_empty()).unwrap_or(false)
                            || existing.links.as_ref().map(|v| !v.is_empty()).unwrap_or(false));

                    if incoming_is_recall_shell && existing_has_substance {
                        // 防撤回核心：服务端把这条改成了撤回提示，保留本地原始正文与媒体！
                        if !existing.recalled {
                            existing.recalled = true;
                            existing.recalled_at = Some(now);
                            existing.system_kind = None;
                            newly_recalled += 1;
                            dirty = true;
                        }
                    } else if !existing.recalled {
                        // 正常消息：补充更完整的头像/昵称/群主标记，但绝不用空文本覆盖已有正文
                        if existing.text.trim().is_empty() && !m.text.trim().is_empty() {
                            existing.text = m.text.clone();
                            dirty = true;
                        }
                        if existing.avatar.is_empty() && !m.avatar.is_empty() {
                            existing.avatar = m.avatar.clone();
                            dirty = true;
                        }
                        if existing.sender.is_empty() && !m.sender.is_empty() {
                            existing.sender = m.sender.clone();
                            dirty = true;
                        }
                        if m.is_owner && !existing.is_owner {
                            existing.is_owner = true;
                            dirty = true;
                        }
                        if existing.media.is_none() && m.media.is_some() {
                            existing.media = m.media.clone();
                            dirty = true;
                        }
                        if existing.links.is_none() && m.links.is_some() {
                            existing.links = m.links.clone();
                            dirty = true;
                        }
                        if existing.system_kind.is_none() && m.system_kind.is_some() {
                            existing.system_kind = m.system_kind.clone();
                            dirty = true;
                        }
                    }
                } else {
                    let mut inserted = m.clone();
                    if inserted.recalled && inserted.recalled_at.is_none() {
                        inserted.recalled_at = Some(now);
                    }
                    if !inserted.is_self
                        && inserted.system_kind.is_none()
                        && id_num > last_read_id
                        && Self::is_vip_sender(&meta_snapshot, chat_id, &inserted.sender_id)
                    {
                        newly_owner_msgs += 1;
                    }
                    bt.insert(id_num, inserted);
                    newly_added += 1;
                    dirty = true;
                }
            }

            // 2. 窗口消失型撤回检测：在服务端返回的 [min_id, max_id] 区间内，
            // 如果本地曾归档过某条正常消息、但本次服务端响应里凭空消失了 → 标记为已撤回并保留！
            if let (Some(lo), Some(hi)) = (min_id, max_id) {
                if fetched_ids.len() >= 2 {
                    for (&id_num, existing) in bt.range_mut(lo..=hi) {
                        if !fetched_ids.contains(&id_num)
                            && !existing.recalled
                            && existing.system_kind.is_none()
                            && (!existing.text.trim().is_empty()
                                || existing.media.as_ref().map(|v| !v.is_empty()).unwrap_or(false))
                        {
                            existing.recalled = true;
                            existing.recalled_at = Some(now);
                            newly_recalled += 1;
                            dirty = true;
                        }
                    }
                }
                // 若是最新一页，服务端最新消息之后还存在本地旧消息（说明最新那条被秒撤了！）
                if is_latest_page && !fetched_ids.is_empty() {
                    let tail_ids: Vec<u128> = bt
                        .range((std::ops::Bound::Excluded(hi), std::ops::Bound::Unbounded))
                        .map(|(&k, _)| k)
                        .collect();
                    for id_num in tail_ids {
                        if let Some(existing) = bt.get_mut(&id_num) {
                            // 仅针对已确认不是刚发送瞬态的消息（距离消息时间超过 2 秒）
                            let msg_ts = message_unix_secs(&existing.created_at).unwrap_or(0);
                            if !existing.recalled
                                && existing.system_kind.is_none()
                                && (msg_ts == 0 || now - msg_ts >= 2)
                                && (!existing.text.trim().is_empty()
                                    || existing
                                        .media
                                        .as_ref()
                                        .map(|v| !v.is_empty())
                                        .unwrap_or(false))
                            {
                                existing.recalled = true;
                                existing.recalled_at = Some(now);
                                newly_recalled += 1;
                                dirty = true;
                            }
                        }
                    }
                }
            }

            // 3. 限制单会话归档上限
            while bt.len() > MAX_MESSAGES_PER_CHAT {
                if let Some(&first_k) = bt.keys().next() {
                    bt.remove(&first_k);
                    dirty = true;
                } else {
                    break;
                }
            }

            if dirty {
                self.save_chat(chat_id, bt);
            }

            // 4. 组装返回给前端的合并页（原位保留已撤回消息）
            if let (Some(lo), Some(hi)) = (min_id, max_id) {
                if is_latest_page {
                    bt.range(lo..)
                        .map(|(_, v)| {
                            let mut m = v.clone();
                            m.is_owner = Self::is_group_owner(&meta_snapshot, chat_id, &m.sender_id);
                            m
                        })
                        .collect()
                } else {
                    bt.range(lo..=hi)
                        .map(|(_, v)| {
                            let mut m = v.clone();
                            m.is_owner = Self::is_group_owner(&meta_snapshot, chat_id, &m.sender_id);
                            m
                        })
                        .collect()
                }
            } else if is_latest_page {
                // 服务端偶发空页时兜底返回本地最新 20 条
                let total = bt.len();
                bt.values()
                    .skip(total.saturating_sub(20))
                    .cloned()
                    .collect()
            } else {
                fetched
            }
        };

        // 首次打开尚未建立已读水位线的会话时，如果本次拉到了消息且原本无记录，初始化为最新 id-1 以便不误报大量历史为未读
        // （仅在已有记录之后，新来的消息才会累计进 owner_unread）
        if is_latest_page && last_read_id == 0 {
            if let Some(hi) = max_id {
                if let Ok(mut meta) = self.meta.write() {
                    meta.last_read_msg_id
                        .entry(chat_id.to_string())
                        .or_insert_with(|| hi.to_string());
                }
                self.save_meta();
            }
        }

        MergeChatResult {
            messages: out_messages,
            newly_added,
            newly_recalled,
            newly_owner_msgs,
        }
    }

    /// 用本地归档信息丰富会话列表（群主信息、群主/星标未读数、已截获撤回数、归档总数）
    pub fn enrich_chat_list(&self, items: &mut [ChatItem]) {
        let meta = self.meta.read().map(|m| m.clone()).unwrap_or_default();
        let chats = self.chats.read().ok();

        for item in items.iter_mut() {
            if let Some(om) = meta.chat_owners.get(&item.id) {
                if !om.owner_uid.is_empty() {
                    item.owner_uid = Some(om.owner_uid.clone());
                }
                if !om.owner_name.is_empty() {
                    item.owner_name = Some(om.owner_name.clone());
                }
            }
            if let Some(chats_map) = chats.as_ref() {
                if let Some(bt) = chats_map.get(&item.id) {
                    item.archived_count = bt.len() as i64;
                    let last_read = meta
                        .last_read_msg_id
                        .get(&item.id)
                        .and_then(|s| parse_msg_id(s))
                        .unwrap_or(0);
                    let mut owner_unread = 0i64;
                    let mut recalled_count = 0i64;
                    for (&id_num, m) in bt.iter() {
                        if m.recalled {
                            recalled_count += 1;
                        }
                        if last_read > 0
                            && id_num > last_read
                            && !m.is_self
                            && m.system_kind.is_none()
                            && Self::is_vip_sender(&meta, &item.id, &m.sender_id)
                        {
                            owner_unread += 1;
                        }
                    }
                    item.owner_unread = owner_unread;
                    item.recalled_count = recalled_count;
                }
            }
        }
    }

    /// 后台巡检用：筛选出与上次指纹不同（或有未读）的会话 ID 列表
    pub fn diff_changed_chats(&self, items: &[ChatItem]) -> Vec<String> {
        let mut changed_ids = Vec::new();
        let mut dirty = false;
        if let Ok(mut meta) = self.meta.write() {
            for item in items {
                let fp = format!("{}|{}|{}", item.updated_at, item.unread, item.preview);
                let prev = meta.chat_fingerprints.get(&item.id);
                let is_first = prev.is_none();
                let is_diff = prev.map(|p| p != &fp).unwrap_or(true);
                if is_diff {
                    // 首次启动时仅对有未读或排在前列的群/会话做初始抓取，避免瞬间轰炸接口
                    if !is_first || item.unread > 0 || item.is_group {
                        changed_ids.push(item.id.clone());
                    }
                    meta.chat_fingerprints.insert(item.id.clone(), fp);
                    dirty = true;
                }
            }
        }
        if dirty {
            self.save_meta();
        }
        changed_ids
    }

    /// 多维本地检索指定会话的已归档消息（内容 / 发送者昵称 / 起止日期 / 仅群主 / 仅已撤回）
    pub fn search_chat_messages(&self, req: &ChatSearchRequest) -> Vec<ChatMessage> {
        let meta = self.meta.read().map(|m| m.clone()).unwrap_or_default();
        let Ok(chats) = self.chats.read() else {
            return vec![];
        };
        let Some(bt) = chats.get(&req.chat_id) else {
            return vec![];
        };

        let q = req.query.trim().to_lowercase();
        let sender_q = req.sender.trim().to_lowercase();
        let from_ts = if req.date_from.trim().is_empty() {
            None
        } else {
            parse_date_ymd_start(&req.date_from)
        };
        let to_ts = if req.date_to.trim().is_empty() {
            None
        } else {
            parse_date_ymd_start(&req.date_to).map(|s| s + 86400 - 1)
        };
        let limit = req.limit.unwrap_or(200).clamp(1, 500);

        let mut results = Vec::new();
        // 倒序遍历（最新匹配的在前）
        for (_, m) in bt.iter().rev() {
            if req.only_recalled && !m.recalled {
                continue;
            }
            let is_vip = Self::is_vip_sender(&meta, &req.chat_id, &m.sender_id);
            if req.only_owner && !is_vip {
                continue;
            }
            if !sender_q.is_empty() && !m.sender.to_lowercase().contains(&sender_q) {
                continue;
            }
            if from_ts.is_some() || to_ts.is_some() {
                let Some(ts) = message_unix_secs(&m.created_at) else {
                    continue;
                };
                if let Some(lo) = from_ts {
                    if ts < lo {
                        continue;
                    }
                }
                if let Some(hi) = to_ts {
                    if ts > hi {
                        continue;
                    }
                }
            }
            if !q.is_empty() {
                let text_hit = m.text.to_lowercase().contains(&q);
                let link_hit = m
                    .links
                    .as_ref()
                    .map(|ls| {
                        ls.iter().any(|l| {
                            l.title.to_lowercase().contains(&q)
                                || l.long_url.to_lowercase().contains(&q)
                        })
                    })
                    .unwrap_or(false);
                if !text_hit && !link_hit {
                    continue;
                }
            }
            let mut item = m.clone();
            item.is_owner = Self::is_group_owner(&meta, &req.chat_id, &item.sender_id);
            results.push(item);
            if results.len() >= limit {
                break;
            }
        }
        results
    }

    /// 获取某条历史消息周围的本地归档上下文（用于引用跳转 / 搜索结果跳转时补齐未加载的旧消息）
    pub fn get_chat_context_around(
        &self,
        chat_id: &str,
        target_msg_id: &str,
        before: usize,
        after: usize,
    ) -> Vec<ChatMessage> {
        let Some(target_num) = parse_msg_id(target_msg_id) else {
            return vec![];
        };
        let meta = self.meta.read().map(|m| m.clone()).unwrap_or_default();
        let Ok(chats) = self.chats.read() else {
            return vec![];
        };
        let Some(bt) = chats.get(chat_id) else {
            return vec![];
        };
        if !bt.contains_key(&target_num) {
            return vec![];
        }

        let mut prev_part: Vec<ChatMessage> = bt
            .range(..target_num)
            .rev()
            .take(before)
            .map(|(_, v)| v.clone())
            .collect();
        prev_part.reverse();

        let next_part: Vec<ChatMessage> = bt
            .range(target_num..)
            .take(after.saturating_add(1))
            .map(|(_, v)| v.clone())
            .collect();

        prev_part.extend(next_part);
        for m in &mut prev_part {
            m.is_owner = Self::is_group_owner(&meta, chat_id, &m.sender_id);
        }
        prev_part
    }

    /// 在本地归档中按引文作者+文本片段反查原消息 id（供前端点击引用跳转）
    pub fn find_quoted_message(
        &self,
        chat_id: &str,
        before_msg_id: &str,
        author: &str,
        snippet: &str,
    ) -> Option<String> {
        let before_num = parse_msg_id(before_msg_id).unwrap_or(u128::MAX);
        let author_clean = author.trim().trim_start_matches('@').to_lowercase();
        let snippet_clean: String = snippet
            .trim()
            .chars()
            .filter(|c| !c.is_whitespace())
            .take(36)
            .collect::<String>()
            .to_lowercase();
        if snippet_clean.is_empty() && author_clean.is_empty() {
            return None;
        }

        let Ok(chats) = self.chats.read() else {
            return None;
        };
        let bt = chats.get(chat_id)?;

        // 先精确匹配：优先匹配原消息自身正文（而非另一条引用了同句话的消息）
        let mut fallback_author_any: Option<String> = None;
        let mut fallback_text_only: Option<String> = None;
        for (_, m) in bt.range(..before_num).rev() {
            if m.system_kind.is_some() {
                continue;
            }
            let norm: String = m
                .text
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>()
                .to_lowercase();
            let text_ok = if snippet_clean.is_empty() {
                true
            } else {
                norm.contains(&snippet_clean)
                    || (snippet_clean.chars().count() >= 8
                        && norm.contains(
                            &snippet_clean.chars().take(12).collect::<String>(),
                        ))
            };
            if !text_ok {
                continue;
            }
            let author_ok = if author_clean.is_empty() {
                true
            } else {
                m.sender.to_lowercase() == author_clean
                    || m.sender.to_lowercase().contains(&author_clean)
            };
            // 提取消息最后一条分隔线后的自身正文，避免误跳到另一条引用了同句话的回复
            let own_body = m
                .text
                .rsplit("- - -")
                .next()
                .unwrap_or(&m.text)
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>()
                .to_lowercase();
            let own_ok = snippet_clean.is_empty()
                || own_body.contains(&snippet_clean)
                || (snippet_clean.chars().count() >= 8
                    && own_body.contains(
                        &snippet_clean.chars().take(12).collect::<String>(),
                    ));

            if author_ok && own_ok {
                return Some(m.id.clone());
            }
            if author_ok && fallback_author_any.is_none() {
                fallback_author_any = Some(m.id.clone());
            }
            if own_ok && fallback_text_only.is_none() && snippet_clean.chars().count() >= 6 {
                fallback_text_only = Some(m.id.clone());
            }
        }
        fallback_author_any.or(fallback_text_only)
    }

    /// 记录一批拉取到的微博动态：检测内容编辑并持久化快照
    pub fn record_weibo_items(&self, items: &mut [WeiboItem]) {
        if items.is_empty() {
            return;
        }
        let now = now_secs();
        let mut dirty = false;
        if let Ok(mut map) = self.weibos.write() {
            for item in items.iter_mut() {
                if item.id.trim().is_empty() {
                    continue;
                }
                if let Some(entry) = map.get_mut(&item.id) {
                    let old_norm = normalize_weibo_text(&entry.item.text);
                    let new_norm = normalize_weibo_text(&item.text);
                    // 只有非长文截断差异（两者都不含「…全文」且长度变化合理或正文确实改写）才记作编辑版本
                    let is_truncation_only =
                        (entry.item.is_long && !item.is_long && new_norm.starts_with(&old_norm.chars().take(30).collect::<String>()))
                            || (!entry.item.is_long && item.is_long && old_norm.starts_with(&new_norm.chars().take(30).collect::<String>()));

                    if !old_norm.is_empty()
                        && !new_norm.is_empty()
                        && old_norm != new_norm
                        && !is_truncation_only
                    {
                        let already = entry
                            .edit_history
                            .iter()
                            .any(|v| normalize_weibo_text(&v.text) == old_norm);
                        if !already {
                            entry.edit_history.push(WeiboEditVersion {
                                text: entry.item.text.clone(),
                                captured_at: entry.last_seen_at,
                            });
                            if entry.edit_history.len() > 8 {
                                entry.edit_history.remove(0);
                            }
                            dirty = true;
                        }
                    }
                    // 若新的是被截断的短文而旧的已展开全文，保留全文
                    let keep_full = !entry.item.is_long && item.is_long && entry.item.text.len() > item.text.len();
                    if !keep_full {
                        entry.item = item.clone();
                        entry.item.edit_history.clear();
                    }
                    entry.last_seen_at = now;
                    entry.deleted = false;
                    item.edit_history = entry.edit_history.clone();
                } else {
                    let mut clean = item.clone();
                    clean.edit_history.clear();
                    clean.deleted_snapshot = false;
                    map.insert(
                        item.id.clone(),
                        ArchivedWeibo {
                            item: clean,
                            first_seen_at: now,
                            last_seen_at: now,
                            deleted: false,
                            edit_history: vec![],
                        },
                    );
                    dirty = true;
                }
            }

            // 淘汰过旧快照
            if map.len() > MAX_WEIBO_SNAPSHOTS {
                let mut pairs: Vec<(String, i64)> = map
                    .iter()
                    .map(|(k, v)| (k.clone(), v.last_seen_at))
                    .collect();
                pairs.sort_by_key(|(_, ts)| *ts);
                let remove_n = map.len() - MAX_WEIBO_SNAPSHOTS;
                for (k, _) in pairs.into_iter().take(remove_n) {
                    map.remove(&k);
                }
                dirty = true;
            }

            if dirty {
                self.save_weibos(&map);
            }
        }
    }


    /// 记录即刻动态快照（防删除留底）
    pub fn record_jike_items(&self, items: &mut [JikePostItem]) {
        if items.is_empty() { return; }
        if let Ok(mut map) = self.jikes.write() {
            for item in items.iter() {
                if item.id.trim().is_empty() { continue; }
                let clean = item.clone();
                map.insert(item.id.clone(), clean);
            }
            if map.len() > MAX_JIKE_SNAPSHOTS {
                let remove_n = map.len() - MAX_JIKE_SNAPSHOTS;
                let keys: Vec<String> = map.keys().take(remove_n).cloned().collect();
                for k in keys { map.remove(&k); }
            }
            let _ = write_json_atomic(&self.root_dir.join("jike_cache.json"), &JikeCacheFile { items: map.clone() });
        }
    }

    /// 即刻动态详情失败时，从本地快照兜底
    pub fn get_jike_snapshot(&self, id: &str) -> Option<JikePostItem> {
        self.jikes.read().ok().and_then(|m| m.get(id).cloned())
    }

    /// 微博详情接口失败时（秒删 / 仅自己可见 / 无权限），从本地快照兜底返回
    pub fn get_weibo_snapshot(&self, id: &str) -> Option<WeiboItem> {
        let mut dirty = false;
        let out = if let Ok(mut map) = self.weibos.write() {
            if let Some(entry) = map.get_mut(id) {
                if !entry.deleted {
                    entry.deleted = true;
                    dirty = true;
                }
                let mut item = entry.item.clone();
                item.deleted_snapshot = true;
                item.edit_history = entry.edit_history.clone();
                Some(item)
            } else {
                None
            }
        } else {
            None
        };
        if dirty {
            if let Ok(map) = self.weibos.read() {
                self.save_weibos(&map);
            }
        }
        out
    }

    /// 归档统计（供设置页展示）
    pub fn stats(&self) -> ArchiveStats {
        let archived_jikes = self.jikes.read().map(|m| m.len()).unwrap_or(0);
        let (archived_chats, archived_messages, recalled_messages) = self
            .chats
            .read()
            .map(|c| {
                let mut msgs = 0usize;
                let mut recalled = 0usize;
                for bt in c.values() {
                    msgs += bt.len();
                    recalled += bt.values().filter(|m| m.recalled).count();
                }
                (c.len(), msgs, recalled)
            })
            .unwrap_or((0, 0, 0));

        let (archived_weibos, edited_weibos) = self
            .weibos
            .read()
            .map(|w| {
                let edited = w.values().filter(|v| !v.edit_history.is_empty()).count();
                (w.len(), edited)
            })
            .unwrap_or((0, 0));

        ArchiveStats {
            archived_chats,
            archived_messages,
            recalled_messages,
            archived_weibos,
            edited_weibos,
            archived_jikes,
        }
    }
}
