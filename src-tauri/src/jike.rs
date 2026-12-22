use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;

const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Jike/7.0.0";
const DEFAULT_BUNDLE_ID: &str = "com.ruguoapp.jike";
const DEFAULT_APP_VERSION: &str = "7.0.0";
const DEFAULT_ENDPOINT: &str = "https://api.ruguoapp.com";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeAccount {
    pub user_id: String,
    pub username: String,
    pub screen_name: String,
    pub alias: String,
    pub avatar_url: String,
    pub access_token: String,
    pub refresh_token: String,
    pub device_id: String,
    pub idfv: String,
    /// 凭据来源：`web`（App 内浏览器扫码登录，存于 App 数据目录）/ `jike-cli`（复用 ~/.config/jike-cli）
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeRepostTarget {
    pub id: String,
    pub content: String,
    pub user_name: String,
    pub user_id: String,
    pub pictures: Vec<String>,
    pub video_url: Option<String>,
    pub video_cover: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikePostItem {
    pub id: String,
    pub post_type: String,
    pub content: String,
    pub pictures: Vec<String>,
    pub video_url: Option<String>,
    pub video_cover: Option<String>,
    pub user_name: String,
    pub user_id: String,
    pub user_avatar: String,
    pub topic_name: Option<String>,
    pub topic_id: Option<String>,
    pub like_count: i64,
    pub comment_count: i64,
    pub repost_count: i64,
    pub created_at: String,
    pub post_url: String,
    pub target: Option<JikeRepostTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeFeedPage {
    pub items: Vec<JikePostItem>,
    pub load_more_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeReplyItem {
    pub id: String,
    pub content: String,
    pub created_at: String,
    pub user_id: String,
    pub user_name: String,
    pub reply_to_user_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeCommentItem {
    pub id: String,
    pub content: String,
    pub created_at: String,
    pub like_count: i64,
    pub reply_count: i64,
    pub liked: bool,
    pub user_id: String,
    pub user_name: String,
    pub user_avatar: String,
    pub target_id: String,
    pub target_type: String,
    pub replies: Vec<JikeReplyItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeCommentsPage {
    pub comments: Vec<JikeCommentItem>,
    pub load_more_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeNotificationItem {
    pub id: String,
    pub action_type: String,
    pub content: String,
    pub created_at: String,
    pub user_name: String,
    pub user_avatar: String,
    pub reference_content: Option<String>,
    pub target_id: Option<String>,
    pub target_type: Option<String>,
}

/// 即刻圈子（话题）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeTopic {
    pub id: String,
    pub content: String,
    pub brief_intro: String,
    pub subscribers_count: i64,
    pub thumbnail_url: String,
    #[serde(default)]
    pub subscribed: bool,
    #[serde(default)]
    pub in_shortcuts: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeTopicSearchPage {
    pub topics: Vec<JikeTopic>,
    pub load_more_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JikeTopicPage {
    pub items: Vec<JikePostItem>,
    pub load_more_key: Option<String>,
}

pub struct JikeManager {
    account: Mutex<Option<JikeAccount>>,
    client: reqwest::Client,
}

static MANAGER: OnceLock<Arc<JikeManager>> = OnceLock::new();

pub fn get_jike_manager() -> Arc<JikeManager> {
    MANAGER
        .get_or_init(|| {
            let client = reqwest::Client::builder()
                .user_agent(DEFAULT_USER_AGENT)
                .build()
                .expect("jike client");
            Arc::new(JikeManager {
                account: Mutex::new(None),
                client,
            })
        })
        .clone()
}

/// App 自有的即刻凭据文件（浏览器登录写入），启动时由 `init_app_account_path` 设置。
static APP_ACCOUNT_PATH: OnceLock<PathBuf> = OnceLock::new();

pub fn init_app_account_path(data_dir: &std::path::Path) {
    let _ = APP_ACCOUNT_PATH.set(data_dir.join("jike_account.json"));
}

fn app_account_path() -> Option<&'static PathBuf> {
    APP_ACCOUNT_PATH.get()
}

const DEFAULT_DEVICE_ID: &str = "4653BFCE-9D54-471C-809C-422AC240DA7B";
const DEFAULT_IDFV: &str = "5C5FC6BB-F6E6-4689-BB5A-E88763186C55";

fn config_path() -> Option<PathBuf> {
    std::env::var("HOME")
        .ok()
        .map(PathBuf::from)
        .map(|h| h.join(".config").join("jike-cli").join("config.json"))
}

impl JikeManager {
    /// 加载账号：优先 App 内浏览器登录保存的凭据，其次 ~/.config/jike-cli/config.json
    pub async fn load_account(&self) -> Option<JikeAccount> {
        let mut guard = self.account.lock().await;
        if let Some(ref acc) = *guard {
            return Some(acc.clone());
        }

        if let Some(p) = app_account_path() {
            if let Ok(content) = tokio::fs::read_to_string(p).await {
                if let Ok(mut acc) = serde_json::from_str::<JikeAccount>(&content) {
                    if !acc.access_token.is_empty() {
                        acc.source = "web".into();
                        *guard = Some(acc.clone());
                        return Some(acc);
                    }
                }
            }
        }

        let p = config_path()?;
        if !p.exists() {
            return None;
        }

        let content = tokio::fs::read_to_string(&p).await.ok()?;
        let v: Value = serde_json::from_str(&content).ok()?;
        let users = v.get("users").and_then(|u| u.as_array())?;
        if users.is_empty() {
            return None;
        }

        let active_alias = v.get("activeUser").and_then(|s| s.as_str());
        let target = if let Some(alias) = active_alias {
            users
                .iter()
                .find(|u| {
                    u.get("alias").and_then(|s| s.as_str()) == Some(alias)
                        || u.get("userId").and_then(|s| s.as_str()) == Some(alias)
                })
                .unwrap_or(&users[0])
        } else {
            &users[0]
        };

        let user_id = target.get("userId").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let username = target.get("username").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let screen_name = target.get("screenName").and_then(|s| s.as_str()).unwrap_or("即刻用户").to_string();
        let alias = target.get("alias").and_then(|s| s.as_str()).unwrap_or("默认").to_string();
        let access_token = target.get("accessToken").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let refresh_token = target.get("refreshToken").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let device_id = target.get("deviceId").and_then(|s| s.as_str()).unwrap_or(DEFAULT_DEVICE_ID).to_string();
        let idfv = target.get("idfv").and_then(|s| s.as_str()).unwrap_or(DEFAULT_IDFV).to_string();

        let avatar_url = target
            .pointer("/avatarImage/thumbnailUrl")
            .or_else(|| target.pointer("/avatarImage/picUrl"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();

        if access_token.is_empty() {
            return None;
        }

        let acc = JikeAccount {
            user_id,
            username,
            screen_name,
            alias,
            avatar_url,
            access_token,
            refresh_token,
            device_id,
            idfv,
            source: "jike-cli".into(),
        };

        *guard = Some(acc.clone());
        Some(acc)
    }

    /// 浏览器扫码登录后用网页版 localStorage 里的 token 建立账号：
    /// 先拉 /1.0/users/profile 校验并补全昵称头像（401 时用 refresh token 续期一次），再落盘。
    pub async fn login_with_tokens(
        &self,
        access_token: String,
        refresh_token: String,
        device_id: Option<String>,
    ) -> Result<JikeAccount, String> {
        if access_token.trim().is_empty() || refresh_token.trim().is_empty() {
            return Err("未取到即刻登录凭据".into());
        }
        let mut acc = JikeAccount {
            user_id: String::new(),
            username: String::new(),
            screen_name: "即刻用户".into(),
            alias: "网页登录".into(),
            avatar_url: String::new(),
            access_token,
            refresh_token,
            device_id: device_id
                .filter(|d| !d.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_DEVICE_ID.into()),
            idfv: DEFAULT_IDFV.into(),
            source: "web".into(),
        };
        let profile = match self.fetch_profile(&acc).await {
            Ok(v) => v,
            Err(401) => {
                self.refresh_tokens(&mut acc).await?;
                self.fetch_profile(&acc)
                    .await
                    .map_err(|code| format!("即刻凭据校验失败（HTTP {code}）"))?
            }
            Err(code) => return Err(format!("即刻凭据校验失败（HTTP {code}）")),
        };
        let user = profile.get("user").unwrap_or(&profile);
        let s = |k: &str| user.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        acc.user_id = s("id");
        acc.username = s("username");
        if !s("screenName").is_empty() {
            acc.screen_name = s("screenName");
        }
        acc.avatar_url = user
            .pointer("/avatarImage/thumbnailUrl")
            .or_else(|| user.pointer("/avatarImage/picUrl"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        self.save_app_account(&acc).await?;
        *self.account.lock().await = Some(acc.clone());
        Ok(acc)
    }

    /// 退出浏览器登录：删除 App 内保存的凭据（jike-cli 的配置不动）。
    pub async fn logout(&self) -> Result<(), String> {
        if let Some(p) = app_account_path() {
            if p.exists() {
                tokio::fs::remove_file(p)
                    .await
                    .map_err(|e| format!("删除即刻凭据失败：{e}"))?;
            }
        }
        *self.account.lock().await = None;
        Ok(())
    }

    async fn fetch_profile(&self, acc: &JikeAccount) -> Result<Value, u16> {
        let res = self
            .client
            .get(format!("{DEFAULT_ENDPOINT}/1.0/users/profile"))
            .header("x-jike-access-token", &acc.access_token)
            .header("x-jike-device-id", &acc.device_id)
            .header("bundleid", DEFAULT_BUNDLE_ID)
            .header("App-Version", DEFAULT_APP_VERSION)
            .send()
            .await
            .map_err(|_| 0u16)?;
        let status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(status);
        }
        res.json::<Value>().await.map_err(|_| status)
    }

    /// 原子写入（临时文件 + rename），文件自创建起即为 0600。
    async fn save_app_account(&self, acc: &JikeAccount) -> Result<(), String> {
        let p = app_account_path().ok_or("App 数据目录未初始化")?;
        let bytes = serde_json::to_vec_pretty(acc).map_err(|e| e.to_string())?;
        let write = || -> std::io::Result<()> {
            use std::io::Write;
            if let Some(dir) = p.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = p.with_extension("json.tmp");
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut f = opts.open(&tmp)?;
            f.write_all(&bytes)?;
            f.sync_all()?;
            std::fs::rename(&tmp, p)
        };
        write().map_err(|e| format!("保存即刻凭据失败：{e}"))
    }

    /// 保存更新后的 Token 回配置文件
    pub async fn save_tokens(&self, acc: &JikeAccount) {
        if acc.source == "web" {
            let _ = self.save_app_account(acc).await;
            return;
        }
        let p = match config_path() {
            Some(p) => p,
            None => return,
        };
        if let Ok(content) = tokio::fs::read_to_string(&p).await {
            if let Ok(mut v) = serde_json::from_str::<Value>(&content) {
                if let Some(users) = v.get_mut("users").and_then(|u| u.as_array_mut()) {
                    for u in users {
                        if u.get("userId").and_then(|s| s.as_str()) == Some(&acc.user_id)
                            || u.get("alias").and_then(|s| s.as_str()) == Some(&acc.alias)
                        {
                            u["accessToken"] = json!(acc.access_token);
                            u["refreshToken"] = json!(acc.refresh_token);
                            break;
                        }
                    }
                }
                if let Ok(new_content) = serde_json::to_string_pretty(&v) {
                    let _ = tokio::fs::write(&p, new_content).await;
                }
            }
        }
    }

    /// 自动刷新 Token
    pub async fn refresh_tokens(&self, acc: &mut JikeAccount) -> Result<(), String> {
        let res = self
            .client
            .post(format!("{DEFAULT_ENDPOINT}/app_auth_tokens.refresh"))
            .header("Content-Type", "application/json")
            .header("x-jike-refresh-token", &acc.refresh_token)
            .header("x-jike-device-id", &acc.device_id)
            .header("bundleid", DEFAULT_BUNDLE_ID)
            .header("App-Version", DEFAULT_APP_VERSION)
            .send()
            .await
            .map_err(|e| format!("刷新 Token 网络失败: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("刷新 Token 失败（HTTP {}），请重新登录即刻", res.status().as_u16()));
        }

        let val: Value = res
            .json()
            .await
            .map_err(|e| format!("解析刷新 Token 响应失败: {e}"))?;

        if let Some(new_at) = val.get("x-jike-access-token").and_then(|s| s.as_str()) {
            acc.access_token = new_at.to_string();
        }
        if let Some(new_rt) = val.get("x-jike-refresh-token").and_then(|s| s.as_str()) {
            acc.refresh_token = new_rt.to_string();
        }

        self.save_tokens(acc).await;
        Ok(())
    }

    /// 发起即刻 API 请求，支持 401 自动重试续期
    pub async fn request_json(&self, path: &str, body: &Value) -> Result<Value, String> {
        let mut acc = self
            .load_account()
            .await
            .ok_or_else(|| "未登录即刻：请在「设置 → 即刻账号」中用浏览器扫码登录".to_string())?;

        let url = format!("{DEFAULT_ENDPOINT}{path}");

        let send = |acc: &JikeAccount| {
            self.client
                .post(&url)
                .header("Content-Type", "application/json")
                .header("x-jike-access-token", &acc.access_token)
                .header("x-jike-refresh-token", &acc.refresh_token)
                .header("bundleid", DEFAULT_BUNDLE_ID)
                .header("x-jike-device-id", &acc.device_id)
                .header(
                    "x-jike-device-properties",
                    json!({ "idfv": acc.idfv }).to_string(),
                )
                .header("App-Version", DEFAULT_APP_VERSION)
                .json(body)
        };

        let mut res = send(&acc).send().await.map_err(|e| format!("请求失败: {e}"))?;

        // 401 自动续期一次重试
        if res.status().as_u16() == 401 {
            if let Ok(()) = self.refresh_tokens(&mut acc).await {
                {
                    let mut guard = self.account.lock().await;
                    *guard = Some(acc.clone());
                }
                res = send(&acc).send().await.map_err(|e| format!("重试失败: {e}"))?;
            }
        }

        if !res.status().is_success() {
            let status = res.status();
            let err_text = res.text().await.unwrap_or_default();
            return Err(format!("接口返回错误 [{status}]: {err_text}"));
        }

        let json_val = res.json::<Value>().await.map_err(|e| format!("解析 JSON 失败: {e}"))?;
        Ok(json_val)
    }

    /// 发起即刻 GET API 请求，支持 401 自动重试续期
    pub async fn request_get_json(&self, path: &str) -> Result<Value, String> {
        let mut acc = self
            .load_account()
            .await
            .ok_or_else(|| "未登录即刻：请在「设置 → 即刻账号」中用浏览器扫码登录".to_string())?;

        let url = format!("{DEFAULT_ENDPOINT}{path}");

        let send = |acc: &JikeAccount| {
            self.client
                .get(&url)
                .header("x-jike-access-token", &acc.access_token)
                .header("x-jike-refresh-token", &acc.refresh_token)
                .header("bundleid", DEFAULT_BUNDLE_ID)
                .header("x-jike-device-id", &acc.device_id)
                .header(
                    "x-jike-device-properties",
                    json!({ "idfv": acc.idfv }).to_string(),
                )
                .header("App-Version", DEFAULT_APP_VERSION)
        };

        let mut res = send(&acc).send().await.map_err(|e| format!("请求失败: {e}"))?;

        // 401 自动续期一次重试
        if res.status().as_u16() == 401 {
            if let Ok(()) = self.refresh_tokens(&mut acc).await {
                {
                    let mut guard = self.account.lock().await;
                    *guard = Some(acc.clone());
                }
                res = send(&acc).send().await.map_err(|e| format!("重试失败: {e}"))?;
            }
        }

        if !res.status().is_success() {
            let status = res.status();
            let err_text = res.text().await.unwrap_or_default();
            return Err(format!("接口返回错误 [{status}]: {err_text}"));
        }

        let json_val = res.json::<Value>().await.map_err(|e| format!("解析 JSON 失败: {e}"))?;
        Ok(json_val)
    }

    /// 获取即刻动态中视频的高清播放直链
    pub async fn get_video_url(&self, target_id: &str, target_type: &str) -> Option<String> {
        let path = format!(
            "/1.0/mediaMeta/interactive?id={target_id}&type={target_type}&trigger=user"
        );
        match self.request_json(&path, &json!({})).await {
            Ok(v) => v.get("url").and_then(|s| s.as_str()).map(String::from),
            Err(e) => {
                eprintln!("[jike] get_video_url error for {target_id}: {e}");
                None
            }
        }
    }
}

/// 把即刻动态原始对象转换为前端统一的 JikePostItem
pub fn map_jike_post(item: &Value) -> JikePostItem {
    let d = item.get("detail").unwrap_or(item);

    let id = d
        .get("id")
        .or_else(|| item.get("id"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    let post_type = d
        .get("type")
        .or_else(|| item.get("type"))
        .and_then(|s| s.as_str())
        .unwrap_or("ORIGINAL_POST")
        .to_string();

    let content = d
        .get("content")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    let mut pictures = Vec::new();
    if let Some(pics) = d.get("pictures").and_then(|p| p.as_array()) {
        for p in pics {
            if let Some(u) = p
                .get("middlePicUrl")
                .or_else(|| p.get("picUrl"))
                .or_else(|| p.get("thumbnailUrl"))
                .and_then(|s| s.as_str())
            {
                if !u.is_empty() {
                    pictures.push(u.to_string());
                }
            }
        }
    }

    let video_cover = d
        .pointer("/video/image/picUrl")
        .or_else(|| d.pointer("/video/image/thumbnailUrl"))
        .or_else(|| d.pointer("/video/coverUrl"))
        .or_else(|| d.pointer("/video/thumbnailUrl"))
        .and_then(|s| s.as_str())
        .map(String::from);

    let video_url = d
        .pointer("/video/url")
        .or_else(|| d.pointer("/video/playUrl"))
        .and_then(|s| s.as_str())
        .map(String::from);

    let user = d
        .get("user")
        .or_else(|| item.get("user"))
        .or_else(|| item.pointer("/users/0"));

    let user_name = user
        .and_then(|u| u.get("screenName"))
        .and_then(|s| s.as_str())
        .unwrap_or("即友")
        .to_string();
    let user_id = user
        .and_then(|u| u.get("id").or_else(|| u.get("userId")))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let user_avatar = user
        .and_then(|u| {
            u.pointer("/avatarImage/thumbnailUrl")
                .or_else(|| u.pointer("/avatarImage/picUrl"))
                .or_else(|| u.get("profileImageUrl"))
        })
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    let target = d
        .get("target")
        .or_else(|| item.get("target"))
        .and_then(|t| {
            let tid = t.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
            let tcontent = t.get("content").and_then(|s| s.as_str()).unwrap_or("").to_string();
            let tuser = t.get("user");
            let tuser_name = tuser
                .and_then(|u| u.get("screenName"))
                .and_then(|s| s.as_str())
                .unwrap_or("即友")
                .to_string();
            let tuser_id = tuser
                .and_then(|u| u.get("id").or_else(|| u.get("userId")))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            let mut tpics = Vec::new();
            if let Some(pics) = t.get("pictures").and_then(|p| p.as_array()) {
                for p in pics {
                    if let Some(u) = p
                        .get("middlePicUrl")
                        .or_else(|| p.get("picUrl"))
                        .or_else(|| p.get("thumbnailUrl"))
                        .and_then(|s| s.as_str())
                    {
                        if !u.is_empty() {
                            tpics.push(u.to_string());
                        }
                    }
                }
            }
            let t_video_cover = t
                .pointer("/video/image/picUrl")
                .or_else(|| t.pointer("/video/image/thumbnailUrl"))
                .or_else(|| t.pointer("/video/coverUrl"))
                .or_else(|| t.pointer("/video/thumbnailUrl"))
                .and_then(|s| s.as_str())
                .map(String::from);
            let t_video_url = t
                .pointer("/video/url")
                .or_else(|| t.pointer("/video/playUrl"))
                .and_then(|s| s.as_str())
                .map(String::from);

            if tid.is_empty() && tcontent.is_empty() && tpics.is_empty() && t_video_cover.is_none() {
                None
            } else {
                Some(JikeRepostTarget {
                    id: tid,
                    content: tcontent,
                    user_name: tuser_name,
                    user_id: tuser_id,
                    pictures: tpics,
                    video_url: t_video_url,
                    video_cover: t_video_cover,
                })
            }
        });

    let topic = d.get("topic");
    let topic_name = topic
        .and_then(|t| t.get("content"))
        .and_then(|s| s.as_str())
        .map(String::from);
    let topic_id = topic
        .and_then(|t| t.get("id"))
        .and_then(|s| s.as_str())
        .map(String::from);

    let like_count = d.get("likeCount").and_then(|n| n.as_i64()).unwrap_or(0);
    let comment_count = d.get("commentCount").and_then(|n| n.as_i64()).unwrap_or(0);
    let repost_count = d.get("repostCount").and_then(|n| n.as_i64()).unwrap_or(0);
    let created_at = d
        .get("createdAt")
        .or_else(|| d.get("actionTime"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    let post_url = format!("https://web.okjike.com/originalPost/{id}");

    JikePostItem {
        id,
        post_type,
        content,
        pictures,
        video_url,
        video_cover,
        user_name,
        user_id,
        user_avatar,
        topic_name,
        topic_id,
        like_count,
        comment_count,
        repost_count,
        created_at,
        post_url,
        target,
    }
}

/// 拉取即刻关注流动态
pub async fn get_following_feed(load_more_key: Option<String>) -> Result<JikeFeedPage, String> {
    let mgr = get_jike_manager();
    let mut body = json!({
        "limit": 20
    });
    if let Some(ref k) = load_more_key {
        if let Ok(parsed_k) = serde_json::from_str::<Value>(k) {
            body["loadMoreKey"] = parsed_k;
        } else {
            body["loadMoreKey"] = json!(k);
        }
    }

    let val = mgr
        .request_json("/1.0/personalUpdate/followingUpdates", &body)
        .await?;

    let updates = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let mut items: Vec<JikePostItem> = updates
        .iter()
        .filter(|u| {
            // 过滤纯社交动作（如关注用户通知），保留原发、转发等真实内容动态
            let act = u.get("action").and_then(|a| a.as_str());
            act != Some("USER_FOLLOW")
        })
        .map(map_jike_post)
        .filter(|p| {
            // 过滤没有实质内容的空壳卡片
            !p.content.trim().is_empty()
                || !p.pictures.is_empty()
                || p.video_cover.is_some()
                || p.video_url.is_some()
                || p.target.is_some()
        })
        .collect();

    // 批量解析并补充视频播放直链
    for p in &mut items {
        if p.video_cover.is_some() && p.video_url.is_none() {
            if let Some(v_url) = mgr.get_video_url(&p.id, &p.post_type).await {
                p.video_url = Some(v_url);
            }
        }
        if let Some(ref mut t) = p.target {
            if t.video_cover.is_some() && t.video_url.is_none() {
                if let Some(v_url) = mgr.get_video_url(&t.id, "ORIGINAL_POST").await {
                    t.video_url = Some(v_url);
                }
            }
        }
    }

    let next_key = val
        .get("loadMoreKey")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str().map(|s| s.to_string()).unwrap_or_else(|| v.to_string())
        });

    Ok(JikeFeedPage {
        items,
        load_more_key: next_key,
    })
}

/// 拉取即刻推荐信息流（/1.0/recommendFeed/list）
pub async fn get_recommend_feed(load_more_key: Option<String>) -> Result<JikeFeedPage, String> {
    let mgr = get_jike_manager();
    let mut body = json!({
        "limit": 20
    });
    if let Some(ref k) = load_more_key {
        if let Ok(parsed_k) = serde_json::from_str::<Value>(k) {
            body["loadMoreKey"] = parsed_k;
        } else {
            body["loadMoreKey"] = json!(k);
        }
    } else {
        body["trigger"] = json!("user");
    }

    let val = mgr
        .request_json("/1.0/recommendFeed/list", &body)
        .await?;

    let list = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let mut items: Vec<JikePostItem> = list
        .iter()
        .filter(|u| {
            let ty = u.get("type").and_then(|t| t.as_str()).unwrap_or("");
            // 保留原发与转发动态，过滤非内容推荐卡片
            ty.is_empty() || ty == "ORIGINAL_POST" || ty == "REPOST"
        })
        .map(map_jike_post)
        .filter(|p| {
            !p.id.is_empty()
                && (!p.content.trim().is_empty()
                    || !p.pictures.is_empty()
                    || p.video_cover.is_some()
                    || p.video_url.is_some()
                    || p.target.is_some())
        })
        .collect();

    // 批量解析并补充视频播放直链
    for p in &mut items {
        if p.video_cover.is_some() && p.video_url.is_none() {
            if let Some(v_url) = mgr.get_video_url(&p.id, &p.post_type).await {
                p.video_url = Some(v_url);
            }
        }
        if let Some(ref mut t) = p.target {
            if t.video_cover.is_some() && t.video_url.is_none() {
                if let Some(v_url) = mgr.get_video_url(&t.id, "ORIGINAL_POST").await {
                    t.video_url = Some(v_url);
                }
            }
        }
    }

    let next_key = val
        .get("loadMoreKey")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str().map(|s| s.to_string()).unwrap_or_else(|| v.to_string())
        });

    Ok(JikeFeedPage {
        items,
        load_more_key: next_key,
    })
}

/// 拉取即刻通知列表
pub async fn get_notifications(load_more_key: Option<String>) -> Result<Vec<JikeNotificationItem>, String> {
    let mgr = get_jike_manager();
    let mut body = json!({
        "limit": 20
    });
    if let Some(ref k) = load_more_key {
        body["loadMoreKey"] = json!(k);
    }

    let val = mgr.request_json("/1.0/notifications/list", &body).await?;
    let list = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let mut notifs = Vec::new();
    for it in list {
        let id = it.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let action_type = it.get("type").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let content = it
            .get("content")
            .or_else(|| it.pointer("/actionItem/content"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        let created_at = it.get("createdAt").and_then(|s| s.as_str()).unwrap_or("").to_string();

        let user = it.get("actionItem").and_then(|a| a.get("users")).and_then(|u| u.as_array()).and_then(|arr| arr.first());
        let user_name = user
            .and_then(|u| u.get("screenName"))
            .and_then(|s| s.as_str())
            .unwrap_or("即友")
            .to_string();
        let user_avatar = user
            .and_then(|u| u.pointer("/avatarImage/thumbnailUrl").or_else(|| u.pointer("/avatarImage/picUrl")))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();

        let ref_content = it
            .pointer("/referenceItem/content")
            .and_then(|s| s.as_str())
            .map(String::from);

        let target_id = it
            .pointer("/referenceItem/id")
            .or_else(|| it.pointer("/actionItem/id"))
            .and_then(|s| s.as_str())
            .map(String::from);

        let target_type = it
            .pointer("/referenceItem/type")
            .or_else(|| it.pointer("/actionItem/type"))
            .and_then(|s| s.as_str())
            .map(String::from);

        notifs.push(JikeNotificationItem {
            id,
            action_type,
            content,
            created_at,
            user_name,
            user_avatar,
            reference_content: ref_content,
            target_id,
            target_type,
        });
    }

    Ok(notifs)
}

/// 拉取即刻单条动态的主评论列表
pub async fn get_comments(
    target_id: String,
    target_type: Option<String>,
    load_more_key: Option<String>,
) -> Result<JikeCommentsPage, String> {
    let mgr = get_jike_manager();
    let tt = target_type.unwrap_or_else(|| "ORIGINAL_POST".to_string());
    let mut body = json!({
        "targetId": target_id,
        "targetType": tt,
        "order": "LIKES",
        "limit": 20,
    });
    if let Some(ref k) = load_more_key {
        if let Ok(parsed_k) = serde_json::from_str::<Value>(k) {
            body["loadMoreKey"] = parsed_k;
        } else {
            body["loadMoreKey"] = json!(k);
        }
    }

    let val = mgr.request_json("/1.0/comments/listPrimary", &body).await?;
    let list = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let mut comments = Vec::new();
    for it in list {
        let id = it.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let content = it.get("content").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let created_at = it.get("createdAt").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let like_count = it.get("likeCount").and_then(|n| n.as_i64()).unwrap_or(0);
        let reply_count = it.get("replyCount").and_then(|n| n.as_i64()).unwrap_or(0);
        let liked = it.get("liked").and_then(|b| b.as_bool()).unwrap_or(false);

        let user = it.get("user");
        let user_id = user.and_then(|u| u.get("id")).and_then(|s| s.as_str()).unwrap_or("").to_string();
        let user_name = user.and_then(|u| u.get("screenName")).and_then(|s| s.as_str()).unwrap_or("即友").to_string();
        let user_avatar = user
            .and_then(|u| u.pointer("/avatarImage/thumbnailUrl").or_else(|| u.pointer("/avatarImage/picUrl")))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();

        let item_target_id = it.get("targetId").and_then(|s| s.as_str()).unwrap_or(&target_id).to_string();
        let item_target_type = it.get("targetType").and_then(|s| s.as_str()).unwrap_or(&tt).to_string();

        let mut replies = Vec::new();
        if let Some(hr) = it.get("hotReplies").and_then(|r| r.as_array()) {
            for r in hr {
                let r_id = r.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string();
                let r_content = r.get("content").and_then(|s| s.as_str()).unwrap_or("").to_string();
                let r_created_at = r.get("createdAt").and_then(|s| s.as_str()).unwrap_or("").to_string();
                let r_user = r.get("user");
                let r_user_id = r_user.and_then(|u| u.get("id")).and_then(|s| s.as_str()).unwrap_or("").to_string();
                let r_user_name = r_user.and_then(|u| u.get("screenName")).and_then(|s| s.as_str()).unwrap_or("即友").to_string();
                let r_reply_to = r
                    .pointer("/replyToComment/user/screenName")
                    .and_then(|s| s.as_str())
                    .map(String::from);

                replies.push(JikeReplyItem {
                    id: r_id,
                    content: r_content,
                    created_at: r_created_at,
                    user_id: r_user_id,
                    user_name: r_user_name,
                    reply_to_user_name: r_reply_to,
                });
            }
        }

        comments.push(JikeCommentItem {
            id,
            content,
            created_at,
            like_count,
            reply_count,
            liked,
            user_id,
            user_name,
            user_avatar,
            target_id: item_target_id,
            target_type: item_target_type,
            replies,
        });
    }

    let next_key = val
        .get("loadMoreKey")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str().map(|s| s.to_string()).unwrap_or_else(|| v.to_string())
        });

    Ok(JikeCommentsPage {
        comments,
        load_more_key: next_key,
    })
}

/// 发送即刻评论（支持回复某条具体评论）
pub async fn add_comment(
    target_id: String,
    target_type: Option<String>,
    content: String,
    reply_to_comment_id: Option<String>,
) -> Result<Value, String> {
    let mgr = get_jike_manager();
    let tt = target_type.unwrap_or_else(|| "ORIGINAL_POST".to_string());
    let mut body = json!({
        "targetId": target_id,
        "targetType": tt,
        "content": content,
        "syncToPersonalUpdates": false,
        "pictureKeys": []
    });
    if let Some(ref rid) = reply_to_comment_id {
        if !rid.trim().is_empty() {
            body["replyToCommentId"] = json!(rid);
        }
    }

    mgr.request_json("/1.0/comments/add", &body).await
}

/// 点赞即刻评论
pub async fn like_comment(comment_id: String, target_type: Option<String>) -> Result<Value, String> {
    let mgr = get_jike_manager();
    let tt = target_type.unwrap_or_else(|| "ORIGINAL_POST".to_string());
    let body = json!({
        "id": comment_id,
        "targetType": tt
    });
    mgr.request_json("/1.0/comments/like", &body).await
}

/// 取消点赞即刻评论
pub async fn unlike_comment(comment_id: String, target_type: Option<String>) -> Result<Value, String> {
    let mgr = get_jike_manager();
    let tt = target_type.unwrap_or_else(|| "ORIGINAL_POST".to_string());
    let body = json!({
        "id": comment_id,
        "targetType": tt
    });
    mgr.request_json("/1.0/comments/unlike", &body).await
}

/// 发布一条即刻动态
pub async fn create_post(content: String, topic_id: Option<String>) -> Result<Value, String> {
    let mgr = get_jike_manager();
    let mut body = json!({
        "content": content
    });
    if let Some(tid) = topic_id {
        if !tid.trim().is_empty() {
            body["submitToTopic"] = json!(tid);
        }
    }

    mgr.request_json("/1.0/originalPosts/create", &body).await
}

/// 点赞即刻动态
pub async fn like_post(post_id: String, post_type: String) -> Result<Value, String> {
    let mgr = get_jike_manager();
    let body = json!({
        "id": post_id,
        "type": post_type
    });

    mgr.request_json("/1.0/likes/create", &body).await
}

/// 取消点赞即刻动态
pub async fn unlike_post(post_id: String, post_type: String) -> Result<Value, String> {
    let mgr = get_jike_manager();
    let path = match post_type.as_str() {
        "REPOST" => "/1.0/reposts/unlike",
        _ => "/1.0/originalPosts/unlike",
    };
    let body = json!({
        "id": post_id
    });

    mgr.request_json(path, &body).await
}

/// URL query 参数安全编码（保留 RFC 3986 非保留字符）
fn encode_query_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// 把即刻圈子原始对象转成 JikeTopic
fn map_topic(t: &Value) -> JikeTopic {
    fn pick_non_empty(v: Option<&Value>) -> Option<&str> {
        v.and_then(|s| s.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
    let thumbnail_url = pick_non_empty(t.pointer("/squarePicture/thumbnailUrl"))
        .or_else(|| pick_non_empty(t.pointer("/squarePicture/smallPicUrl")))
        .or_else(|| pick_non_empty(t.pointer("/squarePicture/picUrl")))
        .or_else(|| pick_non_empty(t.get("thumbnailUrl")))
        .or_else(|| pick_non_empty(t.get("pictureUrl")))
        .unwrap_or("")
        .to_string();

    let subscribed = t
        .get("subscribedStatusRawValue")
        .and_then(|n| n.as_i64())
        .map(|n| n > 0)
        .unwrap_or(false);

    let in_shortcuts = t
        .get("inShortcuts")
        .and_then(|b| b.as_bool())
        .unwrap_or(false);

    JikeTopic {
        id: t.get("id").and_then(|s| s.as_str()).unwrap_or("").to_string(),
        content: t.get("content").and_then(|s| s.as_str()).unwrap_or("").to_string(),
        brief_intro: t
            .get("briefIntro")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string(),
        subscribers_count: t.get("subscribersCount").and_then(|n| n.as_i64()).unwrap_or(0),
        thumbnail_url,
        subscribed,
        in_shortcuts,
    }
}

/// 拉取当前账号线上已订阅/收藏的圈子列表
pub async fn jike_list_subscribed_topics(
    load_more_key: Option<String>,
) -> Result<JikeTopicSearchPage, String> {
    let mgr = get_jike_manager();
    let acc = mgr
        .load_account()
        .await
        .ok_or_else(|| "未登录即刻：请在「设置 → 即刻账号」中用浏览器扫码登录".to_string())?;

    let mut username = acc.username.trim().to_string();
    if username.is_empty() {
        let profile = mgr.request_get_json("/1.0/users/profile").await?;
        username = profile
            .pointer("/user/username")
            .or_else(|| profile.get("username"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
    }
    if username.is_empty() {
        return Err("无法获取即刻用户名，请重新登录即刻".into());
    }

    let mut body = json!({
        "username": username,
        "limit": 30,
        "sortBy": "DEFAULT"
    });
    if let Some(ref k) = load_more_key {
        if let Ok(parsed_k) = serde_json::from_str::<Value>(k) {
            body["loadMoreKey"] = parsed_k;
        } else {
            body["loadMoreKey"] = json!(k);
        }
    }

    let val = mgr.request_json("/1.0/topics/listSubscribed", &body).await?;
    let list = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let topics: Vec<JikeTopic> = list
        .iter()
        .map(|raw| {
            let mut topic = map_topic(raw);
            // listSubscribed 返回的圈子，若 subscribedStatusRawValue 缺省也视为已收藏
            topic.subscribed = raw
                .get("subscribedStatusRawValue")
                .and_then(|n| n.as_i64())
                .map(|n| n > 0)
                .unwrap_or(true);
            topic
        })
        .collect();

    let next_key = val
        .get("loadMoreKey")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| v.to_string())
        });

    Ok(JikeTopicSearchPage {
        topics,
        load_more_key: next_key,
    })
}

/// 拉取线上置顶常用圈子列表
pub async fn jike_list_shortcut_topics() -> Result<Vec<JikeTopic>, String> {
    let mgr = get_jike_manager();
    let val = mgr.request_get_json("/1.0/shortcuts/listTopping").await?;
    let list = val
        .pointer("/data/shortcuts")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let topics: Vec<JikeTopic> = list
        .iter()
        .map(|raw| {
            let mut topic = map_topic(raw);
            topic.in_shortcuts = true;
            topic.subscribed = true;
            topic
        })
        .collect();

    Ok(topics)
}

/// 拉取单个圈子详情
pub async fn jike_get_topic_detail(topic_id: String) -> Result<JikeTopic, String> {
    let tid = topic_id.trim();
    if tid.is_empty() {
        return Err("圈子 ID 不能为空".into());
    }
    let mgr = get_jike_manager();
    let path = format!("/1.0/topics/getDetail?id={}", encode_query_component(tid));
    let val = mgr.request_get_json(&path).await?;
    let data = val
        .get("data")
        .ok_or_else(|| "获取圈子详情失败：响应缺少 data".to_string())?;
    Ok(map_topic(data))
}

/// 切换圈子线上收藏/加入状态
pub async fn jike_set_topic_subscription(topic_id: String, subscribed: bool) -> Result<bool, String> {
    let tid = topic_id.trim();
    if tid.is_empty() {
        return Err("圈子 ID 不能为空".into());
    }
    let mgr = get_jike_manager();
    let body = json!({
        "subscribed": subscribed,
        "push": subscribed,
        "topicObjectId": tid
    });
    let val = mgr
        .request_json("/1.0/users/topics/changeSubscriptionStatus", &body)
        .await?;
    Ok(val.get("success").and_then(|v| v.as_bool()).unwrap_or(true))
}

/// 切换圈子线上置顶常用状态
pub async fn jike_set_topic_shortcut(topic_id: String, pinned: bool) -> Result<bool, String> {
    let tid = topic_id.trim();
    if tid.is_empty() {
        return Err("圈子 ID 不能为空".into());
    }
    let mgr = get_jike_manager();
    let path = if pinned {
        "/1.0/shortcuts/management/topic/add"
    } else {
        "/1.0/shortcuts/management/topic/remove"
    };
    let body = json!({
        "id": tid
    });
    let val = mgr.request_json(path, &body).await?;
    Ok(val.get("success").and_then(|v| v.as_bool()).unwrap_or(true))
}

/// 搜索即刻圈子
pub async fn jike_topic_search(keywords: String, load_more_key: Option<String>) -> Result<JikeTopicSearchPage, String> {
    let mgr = get_jike_manager();
    let mut body = json!({
        "type": "ALL",
        "keywords": keywords,
        "limit": 20
    });
    if let Some(ref k) = load_more_key {
        if let Ok(parsed_k) = serde_json::from_str::<Value>(k) {
            body["loadMoreKey"] = parsed_k;
        } else {
            body["loadMoreKey"] = json!(k);
        }
    }

    let val = mgr.request_json("/1.0/users/topics/search", &body).await?;
    let list = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let topics: Vec<JikeTopic> = list.iter().map(map_topic).collect();

    let next_key = val
        .get("loadMoreKey")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| v.to_string())
        });

    Ok(JikeTopicSearchPage {
        topics,
        load_more_key: next_key,
    })
}

/// 拉取即刻圈子动态（tab: selected=精选 / square=广场）
pub async fn jike_topic_feed(
    topic_id: String,
    tab: Option<String>,
    load_more_key: Option<String>,
) -> Result<JikeTopicPage, String> {
    let mgr = get_jike_manager();
    let tab_name = tab.unwrap_or_else(|| "selected".to_string());
    let path = match tab_name.as_str() {
        "square" => "/1.0/topics/tabs/square/feed",
        _ => "/1.0/topics/tabs/selected/feed",
    };

    let mut body = json!({
        "topicId": topic_id,
        "limit": 20
    });
    if let Some(ref k) = load_more_key {
        if let Ok(parsed_k) = serde_json::from_str::<Value>(k) {
            body["loadMoreKey"] = parsed_k;
        } else {
            body["loadMoreKey"] = json!(k);
        }
    }

    let val = mgr.request_json(path, &body).await?;
    let list = val
        .get("data")
        .and_then(|d| d.as_array())
        .cloned()
        .unwrap_or_default();

    let mut items: Vec<JikePostItem> = list.iter().map(map_jike_post).filter(|p| {
        !p.content.trim().is_empty()
            || !p.pictures.is_empty()
            || p.video_cover.is_some()
            || p.video_url.is_some()
            || p.target.is_some()
    }).collect();

    // 补充视频播放直链
    for p in &mut items {
        if p.video_cover.is_some() && p.video_url.is_none() {
            if let Some(v_url) = mgr.get_video_url(&p.id, &p.post_type).await {
                p.video_url = Some(v_url);
            }
        }
        if let Some(ref mut t) = p.target {
            if t.video_cover.is_some() && t.video_url.is_none() {
                if let Some(v_url) = mgr.get_video_url(&t.id, "ORIGINAL_POST").await {
                    t.video_url = Some(v_url);
                }
            }
        }
    }

    let next_key = val
        .get("loadMoreKey")
        .filter(|v| !v.is_null())
        .map(|v| {
            v.as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| v.to_string())
        });

    Ok(JikeTopicPage {
        items,
        load_more_key: next_key,
    })
}

/// 获取单条即刻动态详情（站内「查看原动态」浮层用；失败时回退本地归档快照）
pub async fn get_post_detail(id: &str, post_type: Option<&str>) -> Result<JikePostItem, String> {
    let mgr = get_jike_manager();
    let prefer_repost = matches!(post_type, Some("REPOST"));
    // 帖子类型未知时先按原帖查，404 再按转发查
    let paths = if prefer_repost {
        vec![
            format!("/1.0/reposts/get?id={}", encode_query_component(id)),
            format!("/1.0/originalPosts/get?id={}", encode_query_component(id)),
        ]
    } else {
        vec![
            format!("/1.0/originalPosts/get?id={}", encode_query_component(id)),
            format!("/1.0/reposts/get?id={}", encode_query_component(id)),
        ]
    };

    let mut last_err = String::new();
    for path in paths {
        match mgr.request_get_json(&path).await {
            Ok(v) => {
                let Some(data) = v.get("data") else {
                    last_err = "动态不存在或已删除".into();
                    continue;
                };
                let mut item = map_jike_post(data);
                // 补充视频播放直链
                if item.video_cover.is_some() && item.video_url.is_none() {
                    if let Some(v_url) = mgr.get_video_url(&item.id, &item.post_type).await {
                        item.video_url = Some(v_url);
                    }
                }
                if let Some(ref mut t) = item.target {
                    if t.video_cover.is_some() && t.video_url.is_none() {
                        if let Some(v_url) = mgr.get_video_url(&t.id, "ORIGINAL_POST").await {
                            t.video_url = Some(v_url);
                        }
                    }
                }
                return Ok(item);
            }
            Err(e) => last_err = e,
        }
    }

    Err(if last_err.is_empty() {
        "动态不存在或已删除".to_string()
    } else {
        last_err
    })
}
