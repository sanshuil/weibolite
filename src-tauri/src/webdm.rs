//! 私信 / 群聊：走 api.weibo.com 网页版聊天接口（webim）。
//!
//! 端点已于 2026-11 实测验证，详见 docs/ENDPOINTS.md：
//! - 会话列表 contacts.json（含群聊，群条目 recipient_id 是 16 位群 id）
//! - 单聊历史 conversation.json → direct_messages[]
//! - 群消息 query_messages.json（⚠️ 参数名是 id 不是 gid）→ messages[]
//! - 发送 new.json（群 togid / 单聊 touid，form-urlencoded）
//! - 通用参数 source=209678993（官方网页聊天 appkey）+ t=毫秒时间戳

use crate::archive::GroupOwnerMeta;
use crate::state::AppState;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// 网页版接口端点集中在这里，方便微博改版时修正
pub mod endpoints {
    /// 会话列表（私信 + 群聊混合）
    pub const CONTACTS: &str = "https://api.weibo.com/webim/2/direct_messages/contacts.json";
    /// 单聊消息记录
    pub const CONVERSATION: &str = "https://api.weibo.com/webim/2/direct_messages/conversation.json";
    /// 发送消息
    pub const SEND: &str = "https://api.weibo.com/webim/2/direct_messages/new.json";
    /// 我加入的群列表
    pub const GROUPS: &str = "https://api.weibo.com/webim/groupchat/query_join_groups.json";
    /// 群消息记录（参数名是 id；⚠️ 无 /2/ 前缀，带 /2/ 会报 20099）
    pub const GROUP_MESSAGES: &str = "https://api.weibo.com/webim/groupchat/query_messages.json";
    /// 群聊发消息（form: id=<gid>&content=...）
    pub const GROUP_SEND: &str = "https://api.weibo.com/webim/groupchat/send_message.json";
    /// 官方网页聊天应用的 appkey（网页版写死的值）
    pub const SOURCE: &str = "209678993";
}

const CHAT_REFERER: &str = "https://api.weibo.com/chat/";

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn webim_get(
    state: &Arc<AppState>,
    cookie: &str,
    url: &str,
    params: &[(&str, String)],
) -> Result<Value, String> {
    let mut req = state
        .http
        .get(url)
        .header("Cookie", cookie)
        .header("Referer", CHAT_REFERER)
        .header("Accept", "application/json, text/plain, */*")
        .query(&[
            ("source", endpoints::SOURCE.to_string()),
            ("t", now_ms().to_string()),
        ]);
    for (k, v) in params {
        req = req.query(&[(k, v)]);
    }
    let resp = req.send().await.map_err(|e| format!("网络请求失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败（HTTP {status}）：{e}。通常是 cookie 失效或接口改版"))?;
    Ok(v)
}

async fn webim_post(
    state: &Arc<AppState>,
    cookie: &str,
    url: &str,
    form: &[(&str, String)],
) -> Result<Value, String> {
    let resp = state
        .http
        .post(url)
        .header("Cookie", cookie)
        .header("Referer", CHAT_REFERER)
        .header("Accept", "application/json, text/plain, */*")
        .query(&[
            ("source", endpoints::SOURCE.to_string()),
            ("t", now_ms().to_string()),
        ])
        .form(form)
        .send()
        .await
        .map_err(|e| format!("网络请求失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败（HTTP {status}）：{e}"))?;
    Ok(v)
}

/// 宽容地从各种可能字段里取字符串
fn pick_str(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            return s.to_string();
        }
        if let Some(n) = v.get(*k).and_then(|x| x.as_i64()) {
            return n.to_string();
        }
    }
    String::new()
}

fn pick_i64(v: &Value, keys: &[&str]) -> i64 {
    for k in keys {
        if let Some(n) = v.get(*k).and_then(|x| x.as_i64()) {
            return n;
        }
    }
    0
}

/// 群 id 是 16 位长数字（微博网页版聊天就是按 id 长度区分群/单聊的）
fn is_group_id(id: &str) -> bool {
    id.len() >= 15 && id.chars().all(|c| c.is_ascii_digit())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ChatItem {
    pub id: String,
    /// 会话标题：单聊是对方昵称，群聊是群名
    pub title: String,
    /// 预览文案（最后一条消息）
    pub preview: String,
    pub unread: i64,
    pub is_group: bool,
    pub avatar: String,
    /// 最后一条消息时间（秒级时间戳或微博时间串，前端统一格式化）
    #[serde(default)]
    pub updated_at: String,
    /// 群主 uid（仅群聊有值）
    #[serde(default)]
    pub owner_uid: Option<String>,
    /// 群主昵称（若本地已见过其发言则自动回填）
    #[serde(default)]
    pub owner_name: Option<String>,
    /// 群主 / 星标成员的新发言未读数（单独气泡展示）
    #[serde(default)]
    pub owner_unread: i64,
    /// 该会话已截获的撤回消息总数
    #[serde(default)]
    pub recalled_count: i64,
    /// 本地已归档消息数
    #[serde(default)]
    pub archived_count: i64,
    /// 群号（如 12345678）
    #[serde(default)]
    pub group_no: Option<String>,
    /// 群公告 / 简介
    #[serde(default)]
    pub summary: Option<String>,
    /// 群当前成员人数
    #[serde(default)]
    pub member_count: Option<i64>,
    /// 群成员上限
    #[serde(default)]
    pub max_member: Option<i64>,
    /// 群管理员 uid 列表
    #[serde(default)]
    pub admin_uids: Vec<String>,
    /// 建群秒级时间戳
    #[serde(default)]
    pub create_time: Option<i64>,
    /// 入群秒级时间戳
    #[serde(default)]
    pub join_time: Option<i64>,
    /// 群微博主页链接
    #[serde(default)]
    pub group_url: Option<String>,
    /// 群消息提醒开关（push == 1）
    #[serde(default)]
    pub push_enabled: Option<bool>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ChatMedia {
    pub media_type: i64,
    pub fid: String,
    pub url: String,
    pub preview_url: String,
    pub live_photo_video_url: Option<String>,
    /// 文件名（私信文件附件）
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub file_size: Option<i64>,
}

/// 消息里解析出的链接卡（微博分享卡 / 网页卡 / 短链），前端渲染成可点胶囊
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ChatLink {
    /// 短链（t.cn），站内解析可跳微博详情
    pub short_url: String,
    /// 长链（info.url_long，可能为空）
    pub long_url: String,
    /// 卡片标题（object.title / 网页标题，可能为空）
    pub title: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ChatMessage {
    pub id: String,
    pub sender: String,
    /// 发送者 uid（点击头像/昵称打开主页）
    #[serde(default)]
    pub sender_id: String,
    /// 发送者头像（群消息来自 from_user，单聊来自 sender）
    pub avatar: String,
    pub text: String,
    /// 群消息是秒级时间戳字符串，单聊是网页时间字符串，前端统一格式化
    pub created_at: String,
    /// true = 自己发的（右对齐）
    pub is_self: bool,
    #[serde(default)]
    pub media: Option<Vec<ChatMedia>>,
    #[serde(default)]
    pub links: Option<Vec<ChatLink>>,
    /// 原始消息 type（群聊普通消息通常为 321）
    #[serde(default)]
    pub msg_type: Option<i64>,
    /// 原始消息 sub_type（如 101 为群系统卡片/通知）
    #[serde(default)]
    pub sub_type: Option<i64>,
    /// 系统消息分类：recall | join | upgrade | early_bird | notice
    #[serde(default)]
    pub system_kind: Option<String>,
    /// true = 在线收到后被撤回（本地归档保留了原文与媒体）
    #[serde(default)]
    pub recalled: bool,
    /// 检测到撤回的 unix 秒时间戳
    #[serde(default)]
    pub recalled_at: Option<i64>,
    /// true = 该消息由群主发送
    #[serde(default)]
    pub is_owner: bool,
    /// 若接口携带原引用消息 id 则透传
    #[serde(default)]
    pub reply_to_id: Option<String>,
}

/// 一页会话消息（旧→新升序）+ 继续加载更早消息的游标
#[derive(Debug, Clone, serde::Serialize)]
pub struct ChatPage {
    pub messages: Vec<ChatMessage>,
    /// 历史翻页游标：群是 max_mid、单聊是 max_id；空串表示没有更早的了
    pub next_cursor: String,
    pub has_more: bool,
}

#[derive(Debug, Clone, Default)]
struct GroupMeta {
    name: String,
    avatar: String,
    owner_uid: String,
    admins: Vec<String>,
    group_no: Option<String>,
    summary: Option<String>,
    member_count: Option<i64>,
    max_member: Option<i64>,
    create_time: Option<i64>,
    join_time: Option<i64>,
    group_url: Option<String>,
    push_enabled: Option<bool>,
}

/// 我加入的群：id -> 群完整元信息
async fn group_map(
    state: &Arc<AppState>,
    cookie: &str,
) -> Result<HashMap<String, GroupMeta>, String> {
    let v = webim_get(state, cookie, endpoints::GROUPS, &[]).await?;
    let mut m = HashMap::new();
    let mut owner_updates: HashMap<String, GroupOwnerMeta> = HashMap::new();
    if let Some(arr) = v.get("join_groups").and_then(|g| g.as_array()) {
        for g in arr {
            let id = pick_str(g, &["id"]);
            let name = pick_str(g, &["name", "system_name"]);
            let avatar = pick_str(g, &["round_avatar", "avatar", "avatar_s"]);
            let owner_uid = pick_str(g, &["owner", "owner_uid", "creator"]);
            let mut admins = Vec::new();
            if let Some(a_arr) = g.get("admins").and_then(|a| a.as_array()) {
                for a in a_arr {
                    if let Some(n) = a.as_i64() {
                        admins.push(n.to_string());
                    } else if let Some(s) = a.as_str() {
                        admins.push(s.to_string());
                    } else if let Some(uid_s) = a.get("uid").and_then(|x| x.as_i64()) {
                        admins.push(uid_s.to_string());
                    }
                }
            }
            let group_no_raw = pick_str(g, &["no"]);
            let summary_raw = pick_str(g, &["summary", "intro", "description"]);
            let group_url_raw = pick_str(g, &["group_url"]);
            let member_count = g.get("member_count").and_then(|x| x.as_i64());
            let max_member = g.get("max_member").and_then(|x| x.as_i64());
            let create_time = g.get("create_time").and_then(|x| x.as_i64()).filter(|&n| n > 0);
            let join_time = g.get("join_time").and_then(|x| x.as_i64()).filter(|&n| n > 0);
            let push_enabled = g.get("push").and_then(|x| x.as_i64()).map(|n| n == 1);

            if !owner_uid.is_empty() || !admins.is_empty() {
                owner_updates.insert(
                    id.clone(),
                    GroupOwnerMeta {
                        owner_uid: owner_uid.clone(),
                        owner_name: String::new(),
                        admin_uids: admins.clone(),
                    },
                );
            }
            m.insert(
                id,
                GroupMeta {
                    name,
                    avatar,
                    owner_uid,
                    admins,
                    group_no: if group_no_raw.is_empty() { None } else { Some(group_no_raw) },
                    summary: if summary_raw.is_empty() { None } else { Some(summary_raw) },
                    member_count,
                    max_member,
                    create_time,
                    join_time,
                    group_url: if group_url_raw.is_empty() { None } else { Some(group_url_raw) },
                    push_enabled,
                },
            );
        }
    }
    state.archive.update_group_owners(owner_updates);
    Ok(m)
}

/// 会话列表（合并私信与群聊）
pub async fn chat_list(
    state: &Arc<AppState>,
    cookie: &str,
    uid: &str,
    _page: u32,
) -> Result<Vec<ChatItem>, String> {
    let groups = group_map(state, cookie).await?;
    let v = webim_get(
        state,
        cookie,
        endpoints::CONTACTS,
        &[("special_source", "3".into()), ("count", "50".into())],
    )
    .await?;
    let contacts = v
        .get("contacts")
        .and_then(|c| c.as_array())
        .cloned()
        .unwrap_or_default();

    let mut out: Vec<ChatItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for c in &contacts {
        let msg = c.get("message").cloned().unwrap_or(Value::Null);
        let user = c.get("user").cloned().unwrap_or(Value::Null);
        let unread = c.get("unread_count").and_then(|u| u.as_i64()).unwrap_or(0);
        let recipient = pick_str(&msg, &["recipient_id"]);
        let sender = pick_str(&msg, &["sender_id"]);
        let group = groups.contains_key(&recipient) || is_group_id(&recipient);
        // 群聊用群 id；单聊用对方 uid（最后一条是自己发的则用 recipient_id）
        let id = if group {
            recipient.clone()
        } else if sender == uid {
            recipient.clone()
        } else {
            sender.clone()
        };
        if id.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let gmeta = groups.get(&id).cloned().unwrap_or_default();
        let title = if group {
            if gmeta.name.is_empty() { "群聊".into() } else { gmeta.name }
        } else {
            let name = pick_str(&user, &["screen_name", "name"]);
            if name.is_empty() {
                pick_str(&msg, &["sender_screen_name"])
            } else {
                name
            }
        };
        let avatar = if group {
            gmeta.avatar
        } else {
            pick_str(&user, &["avatar_hd", "avatar_large", "profile_image_url", "avatar_s"])
        };
        out.push(ChatItem {
            id,
            title,
            preview: pick_str(&msg, &["text"]),
            unread,
            is_group: group,
            avatar,
            updated_at: pick_str(&msg, &["created_at", "time", "ctime"]),
            owner_uid: if gmeta.owner_uid.is_empty() { None } else { Some(gmeta.owner_uid) },
            owner_name: None,
            owner_unread: 0,
            recalled_count: 0,
            archived_count: 0,
            group_no: if group { gmeta.group_no } else { None },
            summary: if group { gmeta.summary } else { None },
            member_count: if group { gmeta.member_count } else { None },
            max_member: if group { gmeta.max_member } else { None },
            admin_uids: if group { gmeta.admins } else { Vec::new() },
            create_time: if group { gmeta.create_time } else { None },
            join_time: if group { gmeta.join_time } else { None },
            group_url: if group { gmeta.group_url } else { None },
            push_enabled: if group { gmeta.push_enabled } else { None },
        });
    }
    state.archive.enrich_chat_list(&mut out);
    Ok(out)
}

/// 打开会话时上报已读（实测单聊 conversation.json 带 mark_read=1 可清服务端未读角标）
///
/// 失败不报错——已读是尽力而为，前端本地也会同时清零。
pub async fn mark_chat_read(
    state: &Arc<AppState>,
    cookie: &str,
    chat_id: &str,
) -> Result<(), String> {
    // 同步推进本地已读水位线（清空群主未读气泡）
    state.archive.mark_chat_read(chat_id);
    if is_group_id(chat_id) {
        // 群聊：query_messages 未证实有 mark_read 参数，带上试一次，失败静默
        let _ = webim_get(
            state,
            cookie,
            endpoints::GROUP_MESSAGES,
            &[
                ("convert_emoji", "1".into()),
                ("query_sender", "1".into()),
                ("id", chat_id.to_string()),
                ("count", "1".into()),
                ("is_sending", "0".into()),
                ("mark_read", "1".into()),
            ],
        )
        .await;
    } else {
        let _ = webim_get(
            state,
            cookie,
            endpoints::CONVERSATION,
            &[
                ("convert_emoji", "1".into()),
                ("uid", chat_id.to_string()),
                ("count", "1".into()),
                ("is_include_group", "0".into()),
                ("mark_read", "1".into()),
            ],
        )
        .await;
    }
    Ok(())
}

/// 会话消息记录（群/单聊自动分流，游标翻页）
///
/// - cursor 为空：拉最新一页
/// - cursor 非空：群用 max_mid、单聊用 max_id 加载更早的历史
/// 返回统一升序（旧→新）的消息 + 下一页游标
pub async fn chat_messages(
    state: &Arc<AppState>,
    cookie: &str,
    uid: &str,
    chat_id: &str,
    cursor: Option<&str>,
) -> Result<ChatPage, String> {
    let group = is_group_id(chat_id);
    let cur = cursor.filter(|c| !c.is_empty()).unwrap_or("");
    let (items, _ascending) = if group {
        let mut params: Vec<(&str, String)> = vec![
            ("convert_emoji", "1".into()),
            ("query_sender", "1".into()),
            ("id", chat_id.to_string()),
            ("count", "20".into()),
            ("is_sending", "0".into()),
        ];
        if !cur.is_empty() {
            // 群历史翻页只认 max_mid（实测 max_id/mid/before_mid 等均被忽略）
            params.push(("max_mid", cur.to_string()));
        }
        let v = webim_get(state, cookie, endpoints::GROUP_MESSAGES, &params).await?;
        if let Some(code) = v.get("error_code").and_then(|c| c.as_i64()) {
            if code != 0 {
                return Err(format!(
                    "读取群消息失败：{}",
                    pick_str(&v, &["error", "message", "msg"])
                ));
            }
        }
        let arr = v
            .get("messages")
            .and_then(|m| m.as_array())
            .cloned()
            .unwrap_or_default();
        (arr, true) // 群消息接口返回旧→新
    } else {
        let mut params: Vec<(&str, String)> = vec![
            ("convert_emoji", "1".into()),
            ("uid", chat_id.to_string()),
            ("count", "20".into()),
            ("is_include_group", "0".into()),
        ];
        if !cur.is_empty() {
            params.push(("max_id", cur.to_string()));
        }
        let v = webim_get(state, cookie, endpoints::CONVERSATION, &params).await?;
        let mut arr = v
            .get("direct_messages")
            .and_then(|m| m.as_array())
            .cloned()
            .unwrap_or_default();
        arr.reverse(); // 单聊接口返回新→旧，反转成旧→新
        (arr, false)
    };

    let mut msgs: Vec<ChatMessage> = items
        .iter()
        .map(|it| map_chat_message(it, group, uid))
        .collect();
    // 统一按消息 id 升序（旧→新），容错乱序响应
    msgs.sort_by_key(|m| m.id.parse::<u128>().unwrap_or(0));

    let raw_count = msgs.len();
    let oldest = msgs.first().map(|m| m.id.clone()).unwrap_or_default();
    let next_cursor = if raw_count == 20 && !oldest.is_empty() {
        oldest
    } else {
        String::new()
    };

    // 合并进本地持久化归档（保留已被撤回的原消息与媒体，并自动标注群主身份）
    let merged = state
        .archive
        .merge_chat_messages(chat_id, msgs, cur.is_empty());

    Ok(ChatPage {
        messages: merged.messages,
        has_more: raw_count == 20,
        next_cursor,
    })
}

/// 识别群/私信中的系统消息子类（recall | join | upgrade | early_bird | notice）
fn classify_system_message(
    it: &Value,
    group: bool,
    from_uid: &str,
    text: &str,
    recall_status: i64,
    msg_type: Option<i64>,
    sub_type: Option<i64>,
) -> Option<String> {
    let t = text.trim();
    let tpl = it.get("template").and_then(|v| v.as_str()).unwrap_or("");
    let is_sys_meta = recall_status != 0
        || sub_type == Some(101)
        || !tpl.is_empty()
        || from_uid.is_empty()
        || from_uid == "0"
        || (group && msg_type.map(|mt| mt != 321 && mt != 0).unwrap_or(false));

    // 1. 撤回系统提示
    if recall_status != 0
        || t.contains("撤回了一条消息")
        || t.contains("撤回了消息")
        || tpl.contains("撤回")
    {
        return Some("recall".into());
    }

    if !is_sys_meta {
        return None;
    }

    let combined = format!("{t} {tpl}");
    // 2. 入群 / 退群 / 邀请
    if combined.contains("加入群聊")
        || combined.contains("加入了群")
        || combined.contains("进入群聊")
        || combined.contains("退出群聊")
        || combined.contains("移出群聊")
        || combined.contains("邀请")
    {
        return Some("join".into());
    }
    // 3. 粉丝升级 / 等级变化
    if combined.contains("升级至")
        || combined.contains("等级")
        || combined.contains("LV")
        || combined.contains("粉丝牌")
        || combined.contains("铁粉")
    {
        return Some("upgrade".into());
    }
    // 4. 早鸟 / 龙王 / 打卡 / 群称号标识
    if combined.contains("早鸟")
        || combined.contains("龙王")
        || combined.contains("打卡")
        || combined.contains("签到")
        || combined.contains("标识")
        || combined.contains("头衔")
        || combined.contains("活跃")
    {
        return Some("early_bird".into());
    }

    // 5. 其他系统通知（如防诈骗资金安全提醒等 sub_type=101 消息）
    Some("notice".into())
}

/// 把群/单聊消息 JSON 映射为统一 ChatMessage
fn map_chat_message(it: &Value, group: bool, uid: &str) -> ChatMessage {
    let (sender, avatar, from_uid, text, created_at) = if group {
        let fu = it.get("from_user").cloned().unwrap_or(Value::Null);
        (
            pick_str(&fu, &["screen_name", "nickname"]),
            pick_str(&fu, &["profile_image_url", "avatar_large", "avatar"]),
            pick_i64(it, &["from_uid"]).to_string(),
            pick_str(it, &["content", "text"]),
            // 群消息的时间是秒级时间戳
            pick_i64(it, &["time"]).to_string(),
        )
    } else {
        let su = it.get("sender").cloned().unwrap_or(Value::Null);
        (
            pick_str(&su, &["screen_name"]),
            pick_str(&su, &["profile_image_url", "avatar_large", "avatar"]),
            pick_i64(it, &["sender_id", "from_uid"]).to_string(),
            pick_str(it, &["text", "content"]),
            pick_str(it, &["created_at", "ctime"]),
        )
    };
    let media_type = it.get("media_type").and_then(|v| v.as_i64()).unwrap_or(0);
    // 文件附件：微博在 msg 的 file_name / object_title / name 里给文件名
    let file_meta = it.get("file_info")
        .or_else(|| it.get("attachment"))
        .or_else(|| it.get("file"));
    let file_name = it.get("file_name")
        .or_else(|| it.get("object_title"))
        .or_else(|| it.get("filename"))
        .or_else(|| file_meta.and_then(|f| f.get("file_name")))
        .or_else(|| file_meta.and_then(|f| f.get("filename")))
        .or_else(|| file_meta.and_then(|f| f.get("name")))
        .and_then(|v| v.as_str())
        .filter(|v| !v.is_empty())
        .map(|v| v.to_string());
    let file_size = it.get("file_size").or_else(|| it.get("size"))
        .or_else(|| file_meta.and_then(|f| f.get("file_size")))
        .or_else(|| file_meta.and_then(|f| f.get("size")))
        .and_then(|v| v.as_i64());
    let mut media_list = Vec::new();

    let mut fids: Vec<String> = Vec::new();
    if let Some(arr) = it.get("fids").and_then(|v| v.as_array()) {
        for v in arr {
            if let Some(s) = v.as_str() {
                fids.push(s.to_string());
            } else if let Some(n) = v.as_i64() {
                fids.push(n.to_string());
            }
        }
    } else if let Some(s) = it.get("fids").and_then(|v| v.as_str()) {
        if !s.is_empty() {
            fids.push(s.to_string());
        }
    } else if let Some(n) = it.get("fids").and_then(|v| v.as_i64()) {
        fids.push(n.to_string());
    }

    let live_fid = it.get("live_photo_video_fid").and_then(|v| {
        if let Some(s) = v.as_str() {
            Some(s.to_string())
        } else if let Some(n) = v.as_i64() {
            Some(n.to_string())
        } else {
            None
        }
    });

    for fid in fids {
        let url = format!("https://upload.api.weibo.com/2/mss/msget?source=209678993&fid={fid}");
        let preview_url = url.clone();
        let live_photo_video_url = live_fid.as_ref().map(|lfid| {
            format!("https://upload.api.weibo.com/2/mss/msget?source=209678993&fid={lfid}")
        });
        media_list.push(ChatMedia {
            media_type: if live_photo_video_url.is_some() { 2 } else { media_type },
            fid,
            url,
            preview_url,
            live_photo_video_url,
            file_name: file_name.clone(),
            file_size,
        });
    }

    if media_list.is_empty() {
        if let Some(arr) = it.get("url_objects").and_then(|v| v.as_array()) {
            for obj in arr {
                // ① 显式微博 status 卡
                if let Some(st) = obj.get("status") {
                    let pic = st
                        .pointer("/page_info/original_pic/url")
                        .or_else(|| st.pointer("/original_pic/url"))
                        .or_else(|| st.get("original_pic"))
                        .or_else(|| st.pointer("/bmiddle_pic/url"))
                        .or_else(|| st.get("bmiddle_pic"))
                        .or_else(|| st.pointer("/thumbnail_pic/url"))
                        .or_else(|| st.get("thumbnail_pic"))
                        .and_then(|s| s.as_str());
                    if let Some(p) = pic {
                        media_list.push(ChatMedia {
                            media_type: 1,
                            fid: String::new(),
                            url: p.to_string(),
                            preview_url: p.to_string(),
                            live_photo_video_url: None,
                            file_name: None,
                            file_size: None,
                        });
                    }
                }
                // ② 卡片对象：分享的微博卡（object_type=status）或带图的网页卡
                let card_obj = obj
                    .pointer("/object/object")
                    .or_else(|| obj.get("object").filter(|o| !o.is_null()));
                if let Some(card_obj) = card_obj {
                    let pic = card_obj
                        .pointer("/page_info/original_pic/url")
                        .or_else(|| card_obj.pointer("/original_pic/url"))
                        .or_else(|| card_obj.get("original_pic"))
                        .or_else(|| card_obj.pointer("/image/url"))
                        .or_else(|| {
                            card_obj
                                .get("image")
                                .and_then(|i| i.as_array())
                                .and_then(|a| a.first())
                                .and_then(|f| f.pointer("/url"))
                        })
                        .and_then(|s| s.as_str());
                    if let Some(p) = pic {
                        media_list.push(ChatMedia {
                            media_type: 1,
                            fid: String::new(),
                            url: p.to_string(),
                            preview_url: p.to_string(),
                            live_photo_video_url: None,
                            file_name: None,
                            file_size: None,
                        });
                    }
                }
            }
        }
    }

    let media = if media_list.is_empty() { None } else { Some(media_list) };

    // 链接卡：把消息里的 t.cn 短链 / 网页卡抽出来给前端渲染成可点胶囊
    let mut links_list: Vec<ChatLink> = Vec::new();
    if let Some(arr) = it.get("url_objects").and_then(|v| v.as_array()) {
        for obj in arr {
            let short_url = obj
                .get("url_ori")
                .and_then(|s| s.as_str())
                .filter(|s| s.starts_with("http"))
                .unwrap_or("")
                .to_string();
            if short_url.is_empty() {
                continue;
            }
            let mut long_url = obj
                .pointer("/info/url_long")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            let card = obj.get("object").filter(|o| !o.is_null());
            let mut title = card
                .and_then(|c| c.get("title"))
                .and_then(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    obj.pointer("/info/title")
                        .and_then(|s| s.as_str())
                        .filter(|s| !s.trim().is_empty())
                })
                .map(|s| s.trim().to_string())
                .unwrap_or_default();

            // 若含有微博 status 对象（微博分享卡）
            if let Some(st) = obj.get("status") {
                let author = st.pointer("/user/screen_name").and_then(|s| s.as_str()).unwrap_or("");
                let st_text = st.get("text").and_then(|s| s.as_str()).unwrap_or("");
                let mid = pick_str(st, &["idstr", "mid", "id"]);
                let st_uid = st.pointer("/user/idstr").or_else(|| st.pointer("/user/id")).and_then(|s| s.as_str()).unwrap_or("");
                if long_url.is_empty() && !mid.is_empty() {
                    long_url = if !st_uid.is_empty() {
                        format!("https://weibo.com/{st_uid}/{mid}")
                    } else {
                        format!("https://m.weibo.cn/status/{mid}")
                    };
                }
                if title.is_empty() {
                    let clean_st: String = st_text.chars().take(30).collect();
                    if !author.is_empty() {
                        title = format!("微博: @{}「{}」", author, clean_st.trim());
                    } else if !clean_st.is_empty() {
                        title = format!("微博「{}」", clean_st.trim());
                    }
                }
            }

            links_list.push(ChatLink {
                short_url,
                long_url,
                title,
            });
        }
    }
    let links = if links_list.is_empty() { None } else { Some(links_list) };

    let msg_type = it.get("type").and_then(|v| v.as_i64());
    let sub_type = it.get("sub_type").and_then(|v| v.as_i64());
    let recall_status = it.get("recall_status").and_then(|v| v.as_i64()).unwrap_or(0);
    let system_kind = classify_system_message(
        it,
        group,
        &from_uid,
        &text,
        recall_status,
        msg_type,
        sub_type,
    );
    let recalled = recall_status != 0;

    // 尝试提取接口可能附带的引用原消息 ID
    let reply_to_id = [
        it.get("reply_msg_id"),
        it.get("reply_mid"),
        it.get("quote_mid"),
        it.pointer("/annotations/reply_msg_id"),
        it.pointer("/annotations/reply_mid"),
        it.pointer("/data/reply_msg_id"),
    ]
    .into_iter()
    .flatten()
    .find_map(|v| {
        if let Some(s) = v.as_str() {
            let s = s.trim();
            if !s.is_empty() && s != "0" {
                return Some(s.to_string());
            }
        }
        if let Some(n) = v.as_i64() {
            if n > 0 {
                return Some(n.to_string());
            }
        }
        None
    });

    ChatMessage {
        id: pick_str(it, &["idstr", "id", "mid"]),
        sender,
        sender_id: from_uid.clone(),
        avatar,
        text,
        created_at,
        is_self: !from_uid.is_empty() && from_uid == uid,
        media,
        links,
        msg_type,
        sub_type,
        system_kind,
        recalled,
        recalled_at: None,
        is_owner: false,
        reply_to_id,
    }
}

/// 发送一条消息（群走 groupchat/send_message.json，单聊走 new.json）
pub async fn send_message(
    state: &Arc<AppState>,
    cookie: &str,
    chat_id: &str,
    text: &str,
) -> Result<Value, String> {
    let (url, form): (&str, Vec<(&str, String)>) = if is_group_id(chat_id) {
        (
            endpoints::GROUP_SEND,
            vec![("id", chat_id.to_string()), ("content", text.to_string())],
        )
    } else {
        (
            endpoints::SEND,
            vec![("touid", chat_id.to_string()), ("content", text.to_string())],
        )
    };
    let v = webim_post(state, cookie, url, &form).await?;
    if let Some(code) = v.get("error_code").and_then(|c| c.as_i64()) {
        if code != 0 {
            return Err(format!(
                "发送失败：{}",
                pick_str(&v, &["error", "message", "msg"])
            ));
        }
    }
    Ok(v)
}
