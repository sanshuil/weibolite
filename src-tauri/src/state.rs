use crate::archive::ArchiveStore;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

fn default_port() -> u16 {
    27149
}
fn default_true() -> bool {
    true
}
fn default_monitor_interval() -> u64 {
    25
}

fn default_watch_max_pages() -> u32 {
    30
}

/// 关注列表检查名单里的一位博主
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WatchTarget {
    pub uid: String,
    #[serde(default)]
    pub name: String,
}

/// 默认名单：孤烟暮蝉（与 weibo-following-law-label 脚本保持一致）
fn default_watch_list() -> Vec<WatchTarget> {
    vec![WatchTarget {
        uid: "2150758415".into(),
        name: "孤烟暮蝉".into(),
    }]
}

/// 本地屏蔽名单里的一位用户
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BlockTarget {
    pub uid: String,
    #[serde(default)]
    pub name: String,
}

/// 全部持久化配置（保存在 App 数据目录 config.json）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Config {
    /// 唯一的 cookie 字段：登录时已合并 wap（m.weibo.cn）与 pc（weibo.com /
    /// api.weibo.com）两域 cookie，时间线 / 发博 / 私信群聊 / @我 全用它
    #[serde(default)]
    pub cookie: String,
    /// 当前登录用户 uid（登录成功后自动回填）
    #[serde(default)]
    pub uid: String,
    #[serde(default = "default_port")]
    pub agent_port: u16,
    #[serde(default = "default_true")]
    pub agent_enabled: bool,
    /// 可选：agent 接口鉴权 token（留空则不鉴权）
    #[serde(default)]
    pub agent_token: String,
    /// 是否开启后台静默巡检（私信防撤回留底 + 群主未读统计）
    #[serde(default = "default_true")]
    pub archive_monitor_enabled: bool,
    /// 后台巡检间隔秒数（10–120，默认 25 秒）
    #[serde(default = "default_monitor_interval")]
    pub archive_monitor_interval_secs: u64,
    /// 是否开启「关注列表检查」：在用户名旁标注关注名单命中结果
    #[serde(default = "default_true")]
    pub watch_enabled: bool,
    /// 自动检测：true=卡片进入视野即排队检查；false=鼠标悬停用户名时才检查（省请求）
    #[serde(default = "default_true")]
    pub watch_auto: bool,
    /// 关注名单（uid + 昵称，UID 精确匹配）
    #[serde(default = "default_watch_list")]
    pub watch_list: Vec<WatchTarget>,
    /// 白名单 uid：跳过检查、不打标
    #[serde(default)]
    pub watch_whitelist: Vec<String>,
    /// 单个用户的关注列表分页检查上限（每页约 20 人，默认 30 页 ≈ 600 人）
    #[serde(default = "default_watch_max_pages")]
    pub watch_max_pages: u32,
    /// 是否开启「查成分」信号源打分（111 人矩阵，参考 weibo-follow-law）
    #[serde(default = "default_true")]
    pub radar_enabled: bool,
    /// 打分敏感度：loose / standard / strict（warn 阈值 3.25 / 2.85 / 2.5）
    #[serde(default)]
    pub radar_sensitivity: String,
    /// 本地屏蔽名单：卡片折叠隐藏，可从微博官方黑名单一键导入
    #[serde(default)]
    pub block_list: Vec<BlockTarget>,
}

impl Config {
    pub fn has_cookie(&self) -> bool {
        !self.cookie.is_empty()
    }

    /// 统一 cookie 入口（现已与 cookie 相同，保留方法便于调用点语义清晰）
    pub fn web_cookie(&self) -> &str {
        self.cookie.trim()
    }
}

/// 共享应用状态
pub struct AppState {
    pub config: RwLock<Config>,
    pub http: reqwest::Client,
    pub config_path: PathBuf,
    /// 当前登录用户 uid 缓存（cookie 换过会重新拉取时失效，这里只做会话内缓存）
    pub uid_cache: RwLock<Option<String>>,
    /// 本地持久化归档库（私信防撤回、群主未读、聊天搜索、微博快照）
    pub archive: Arc<ArchiveStore>,
}

impl AppState {
    pub fn load(config_path: PathBuf) -> Self {
        // 注意：不能 unwrap_or_default()——derive 的 Default 会把 agent_enabled 置为 false，
        // 绕过 serde 字段默认值；用 "{}" 反序列化才能吃到 #[serde(default = ...)]。
        let raw = std::fs::read(&config_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
        let mut config: Config = raw
            .as_ref()
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_else(|| serde_json::from_str("{}").expect("empty config must parse"));
        // 兼容旧配置：旧版把 pc 域 cookie 存在独立的 cookie_pc 字段，
        // 现已合并进唯一 cookie 字段——加载时把旧字段里的键值补进来后即弃用。
        if let Some(v) = raw.as_ref() {
            if let Some(pc) = v.get("cookie_pc").and_then(|s| s.as_str()) {
                let extra: Vec<(String, String)> = pc
                    .split(';')
                    .filter_map(|p| p.trim().split_once('='))
                    .map(|(k, val)| (k.trim().to_string(), val.trim().to_string()))
                    .collect();
                let have: Vec<String> = config
                    .cookie
                    .split(';')
                    .filter_map(|p| p.trim().split_once('='))
                    .map(|(k, _)| k.trim().to_string())
                    .collect();
                let mut merged = config.cookie.trim().to_string();
                for (k, val) in extra {
                    if !have.iter().any(|h| h == &k) {
                        if !merged.is_empty() {
                            merged.push_str("; ");
                        }
                        merged.push_str(&format!("{}={}", k, val));
                    }
                }
                config.cookie = merged;
            }
        }
        let http = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36")
            .build()
            .expect("failed to build http client");
        let archive_dir = config_path
            .parent()
            .map(|p| p.join("archive"))
            .unwrap_or_else(|| PathBuf::from("archive"));
        let archive = Arc::new(ArchiveStore::load(archive_dir));
        Self {
            config: RwLock::new(config),
            http,
            config_path,
            uid_cache: RwLock::new(None),
            archive,
        }
    }

    pub fn save(&self) -> Result<(), String> {
        let cfg = self.config.read().map_err(|e| e.to_string())?;
        if let Some(dir) = self.config_path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let bytes = serde_json::to_vec_pretty(&*cfg).map_err(|e| e.to_string())?;
        std::fs::write(&self.config_path, bytes).map_err(|e| e.to_string())
    }

    pub fn cfg(&self) -> Config {
        self.config.read().map(|c| c.clone()).unwrap_or_default()
    }
}

pub static GLOBAL_STATE: std::sync::OnceLock<std::sync::Arc<AppState>> = std::sync::OnceLock::new();
