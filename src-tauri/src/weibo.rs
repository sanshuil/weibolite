//! weibo.com 网页接口层（cookie 登录，无需开放平台 OAuth）。
//!
//! 目前这里只承载「@我的微博」列表；时间线与发博在 `mapi.rs`（m.weibo.cn），
//! 私信/群聊在 `webdm.rs`（api.weibo.com webim）。端点详见 docs/ENDPOINTS.md。

use crate::percent_decode;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeiboEditVersion {
    pub text: String,
    pub captured_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeiboItem {
    pub id: String,
    pub text: String,
    pub user_name: String,
    /// 作者 uid（关注/取关操作要用）
    pub user_id: String,
    /// 是否已关注该作者（关注流数据里通常带 following 字段）
    pub following: bool,
    pub avatar: String,
    pub created_at: String,
    pub reposts: i64,
    pub comments: i64,
    pub attitudes: i64,
    pub pics: Vec<String>,
    /// 正文是否被截断（长文，需要调 get_full_text 展开全文）
    #[serde(default)]
    pub is_long: bool,
    /// 转发的原微博配图（转发时且原微博带图才有）
    #[serde(default)]
    pub retweeted_pics: Vec<String>,
    /// 视频播放地址（有视频时）
    #[serde(default)]
    pub video_url: Option<String>,
    /// 视频封面图
    #[serde(default)]
    pub video_cover: Option<String>,
    /// 转发的原微博（转发时才有）
    #[serde(default)]
    pub retweeted_id: Option<String>,
    pub retweeted_text: Option<String>,
    /// 转发的原微博正文是否被截断（长文，需要展开全文）
    #[serde(default)]
    pub retweeted_is_long: bool,
    pub retweeted_user: Option<String>,
    /// 转发的原微博作者 uid（点进 TA 主页用）
    #[serde(default)]
    pub retweeted_user_id: Option<String>,
    /// 转发的原微博视频播放地址
    #[serde(default)]
    pub retweeted_video_url: Option<String>,
    /// 转发的原微博视频封面图
    #[serde(default)]
    pub retweeted_video_cover: Option<String>,
    /// 是否来自本地防秒删快照兜底（原微博已删/仅自己可见）
    #[serde(default)]
    pub deleted_snapshot: bool,
    /// 本地记录的历史编辑版本（正文发生改写时保留原版）
    #[serde(default)]
    pub edit_history: Vec<WeiboEditVersion>,
}

/// 分页时间线（瀑布流加载用）
#[derive(Debug, Clone, Serialize)]
pub struct TimelinePage {
    pub items: Vec<WeiboItem>,
    /// 下一页页码（m.weibo.cn /feed/friends 的 page），空串表示没有更多了
    pub next_page: String,
}

/// 规范化图片 URL：补全协议头 + 确保 https + 适度升级清晰度
pub fn normalize_pic(u: &str) -> String {
    if u.is_empty() {
        return String::new();
    }
    let s = if u.starts_with("//") {
        format!("https:{u}")
    } else {
        u.to_string()
    };
    let s = if s.starts_with("http://") {
        s.replacen("http://", "https://", 1)
    } else {
        s
    };
    if s.contains("/thumbnail/") {
        s.replace("/thumbnail/", "/bmiddle/")
    } else {
        s
    }
}

fn trim_end_ws_and_zw(s: &str) -> &str {
    s.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '\u{200b}' | '\u{feff}' | '\u{200c}' | '\u{200d}'))
}

fn trim_end_ellipsis_and_zw(s: &str) -> &str {
    s.trim_end_matches(|c: char| {
        c.is_whitespace() || matches!(c, '…' | '.' | '\u{200b}' | '\u{feff}' | '\u{200c}' | '\u{200d}')
    })
}

/// 去掉正文末尾的「…全文 / …展开」截断尾巴（支持 m.weibo.cn `<a href="/status/xxx">全文</a>`、
/// weibo.com `<span class="expand">展开</span>` 以及 strip_html 后的 `...全文` / `…全文` / `...展开`）
pub fn strip_truncate_tail(text: &str) -> String {
    let t = trim_end_ws_and_zw(text);
    // 1. HTML 锚点：`<a ...>全文</a>` 或 `<a ...>展开</a>`
    if t.ends_with("全文</a>") || t.ends_with("展开</a>") {
        let cut = t.rfind("<a").unwrap_or(t.len());
        return trim_end_ellipsis_and_zw(&t[..cut]).to_string();
    }
    // 2. HTML 展开标签：`<span class="expand">展开</span>` 或 `<span ...>全文</span>`
    if t.ends_with(">展开</span>") || t.ends_with(">全文</span>") {
        let cut = t.rfind("<span").unwrap_or(t.len());
        return trim_end_ellipsis_and_zw(&t[..cut]).to_string();
    }
    // 3. 纯文本尾巴（strip_html 后）：仅在「全文 / 展开」紧跟省略号后才裁剪，避免误伤正常正文
    for kw in ["全文", "展开"] {
        if let Some(rest) = t.strip_suffix(kw) {
            let before = trim_end_ws_and_zw(rest);
            if before.ends_with('…') || before.ends_with("..") {
                return trim_end_ellipsis_and_zw(before).to_string();
            }
        }
    }
    t.to_string()
}

/// 判断正文是否为截断的长文
pub fn is_truncated(text: &str, is_long: bool) -> bool {
    if is_long {
        return true;
    }
    let t = trim_end_ws_and_zw(text);
    if t.ends_with("全文</a>")
        || t.ends_with("展开</a>")
        || t.ends_with(">展开</span>")
        || t.ends_with(">全文</span>")
    {
        return true;
    }
    for kw in ["全文", "展开"] {
        if let Some(rest) = t.strip_suffix(kw) {
            let before = trim_end_ws_and_zw(rest);
            if before.ends_with('…') || before.ends_with("..") {
                return true;
            }
        }
    }
    false
}

fn json_id_string(v: &Value) -> Option<String> {
    for k in ["idstr", "id", "mid", "mblogid", "bid"] {
        if let Some(x) = v.get(k) {
            if let Some(s) = x.as_str() {
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            } else if let Some(n) = x.as_i64() {
                return Some(n.to_string());
            }
        }
    }
    None
}

/// 把原始微博 JSON 映射为前端友好的结构
pub fn map_weibo(w: &Value) -> WeiboItem {
    let user = w.get("user").cloned().unwrap_or(Value::Null);
    let pics = crate::mapi::extract_pics(w);
    let rt = w.get("retweeted_status").filter(|v| !v.is_null());
    let retweeted_pics = rt.map(crate::mapi::extract_pics).unwrap_or_default();
    let raw_text = w
        .get("text")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let long = w.get("isLongText").and_then(|b| b.as_bool()).unwrap_or(false)
        || is_truncated(&raw_text, false);
    let raw_rt_text = rt
        .and_then(|r| r.get("text"))
        .and_then(|s| s.as_str())
        .map(String::from);
    let retweeted_is_long = rt
        .map(|r| {
            r.get("isLongText").and_then(|b| b.as_bool()).unwrap_or(false)
                || raw_rt_text
                    .as_deref()
                    .map(|t| is_truncated(t, false))
                    .unwrap_or(false)
        })
        .unwrap_or(false);
    let retweeted_id = rt.and_then(json_id_string);
    let (video_url, video_cover) = crate::mapi::extract_video(w);
    let (retweeted_video_url, retweeted_video_cover) = match rt {
        Some(r) => crate::mapi::extract_video(r),
        None => (None, None),
    };
    WeiboItem {
        id: json_id_string(w).unwrap_or_default(),
        text: strip_truncate_tail(&raw_text),
        user_name: user
            .get("screen_name")
            .and_then(|s| s.as_str())
            .unwrap_or("(未知用户)")
            .to_string(),
        user_id: user
            .get("idstr")
            .or_else(|| user.get("id"))
            .and_then(|v| {
                if let Some(s) = v.as_str() {
                    Some(s.to_string())
                } else {
                    v.as_i64().map(|n| n.to_string())
                }
            })
            .unwrap_or_default(),
        following: user.get("following").and_then(|f| f.as_bool()).unwrap_or(false),
        avatar: user
            .get("profile_image_url")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string(),
        created_at: w
            .get("created_at")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string(),
        reposts: w.get("reposts_count").and_then(|c| c.as_i64()).unwrap_or(0),
        comments: w.get("comments_count").and_then(|c| c.as_i64()).unwrap_or(0),
        attitudes: w.get("attitudes_count").and_then(|c| c.as_i64()).unwrap_or(0),
        pics,
        is_long: long,
        retweeted_pics,
        video_url,
        video_cover,
        retweeted_id,
        retweeted_text: raw_rt_text.map(|t| strip_truncate_tail(&t)),
        retweeted_is_long,
        retweeted_user: rt
            .and_then(|r| r.get("user"))
            .and_then(|u| u.get("screen_name"))
            .and_then(|s| s.as_str())
            .map(String::from),
        retweeted_user_id: rt
            .and_then(|r| r.get("user"))
            .and_then(|u| {
                u.get("idstr")
                    .or_else(|| u.get("id"))
            })
            .and_then(|v| {
                if let Some(s) = v.as_str() {
                    Some(s.to_string())
                } else {
                    v.as_i64().map(|n| n.to_string())
                }
            }),
        retweeted_video_url,
        retweeted_video_cover,
        deleted_snapshot: false,
        edit_history: vec![],
    }
}

/// 从 cookie 串里提取 XSRF-TOKEN（weibo.com ajax 接口需要）
pub fn xsrf_token(cookie: &str) -> Option<String> {
    cookie.split(';').find_map(|p| {
        let mut kv = p.trim().splitn(2, '=');
        let k = kv.next()?.trim();
        if k == "XSRF-TOKEN" {
            Some(kv.next().unwrap_or("").to_string())
        } else {
            None
        }
    })
}

/// @我的微博（weibo.com 网页接口 /ajax/statuses/mentions，cookie + XSRF 即可）
pub async fn mentions_web(
    state: &Arc<AppState>,
    cookie: &str,
    page: u32,
) -> Result<Vec<WeiboItem>, String> {
    let mut req = state
        .http
        .get("https://weibo.com/ajax/statuses/mentions")
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .query(&[("page", page.to_string()), ("count", "20".to_string())]);
    if let Some(t) = xsrf_token(cookie) {
        req = req.header("X-XSRF-TOKEN", t);
    }
    let resp = req.send().await.map_err(|e| format!("网络请求失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败（HTTP {status}）：{e}。通常是 cookie 失效"))?;
    let statuses = v
        .pointer("/data/statuses")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(statuses
        .iter()
        .map(|w| {
            let mut item = map_weibo(w);
            item.text = strip_truncate_tail(&crate::mapi::strip_html(&item.text));
            item.retweeted_text = item
                .retweeted_text
                .map(|t| strip_truncate_tail(&crate::mapi::strip_html(&t)));
            item
        })
        .collect())
}

/// 关注列表检查：单个关注用户条目
#[derive(Debug, Clone, Serialize)]
pub struct FollowingUser {
    pub uid: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// 关注列表分页结果（weibo.com/ajax/friendships/friends）
#[derive(Debug, Clone, Serialize)]
pub struct FollowingPage {
    pub ok: bool,
    pub users: Vec<FollowingUser>,
    /// 接口报错 / 需要验证时的提示（ok=false 时前端据此暂停队列）
    pub message: Option<String>,
    /// 该用户可见关注总数（接口不保证返回）
    pub total: Option<i64>,
    /// 下一页游标，"0" 或空表示没有更多
    pub next_cursor: String,
    /// 微博仅返回部分可见关注（有被过滤的关注）
    pub has_filtered: bool,
}

/// 拉取某用户可见关注列表的一页（cookie + XSRF，带 X-Requested-With）。
/// 接口路径与响应结构参考 weibo-following-law-label / weibo-cli：
/// `data.users[]`（idstr/screen_name/verified_reason/description）、
/// `data.total_number`、`data.next_cursor`、`data.has_filtered_attentions`。
pub async fn following_page(
    state: &Arc<AppState>,
    cookie: &str,
    uid: &str,
    page: u32,
) -> Result<FollowingPage, String> {
    let uid = uid.trim();
    if uid.is_empty() || !uid.chars().all(|c| c.is_ascii_digit()) {
        return Err("无效的用户 UID".into());
    }
    let mut req = state
        .http
        .get("https://weibo.com/ajax/friendships/friends")
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .query(&[
            ("uid", uid.to_string()),
            ("page", page.to_string()),
            ("count", "20".to_string()),
        ]);
    if let Some(t) = xsrf_token(cookie) {
        req = req.header("X-XSRF-TOKEN", t);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("拉取关注列表失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析关注列表响应失败（HTTP {status}）：{e}。通常是 cookie 失效"))?;

    let ok = v.get("ok").and_then(|o| o.as_i64()).unwrap_or(-1) == 1;
    if !ok {
        let msg = v
            .get("msg")
            .or_else(|| v.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("微博接口返回异常")
            .to_string();
        return Ok(FollowingPage {
            ok: false,
            users: vec![],
            message: Some(msg),
            total: None,
            next_cursor: String::new(),
            has_filtered: false,
        });
    }
    let data = v.get("data").cloned().unwrap_or_else(|| v.clone());
    let mut users = Vec::new();
    for u in data
        .get("users")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default()
    {
        let uid_s = u
            .get("idstr")
            .or_else(|| u.get("id"))
            .and_then(|x| {
                if let Some(s) = x.as_str() {
                    Some(s.to_string())
                } else {
                    x.as_i64().map(|n| n.to_string())
                }
            })
            .unwrap_or_default();
        if uid_s.is_empty() {
            continue;
        }
        users.push(FollowingUser {
            uid: uid_s,
            name: u
                .get("screen_name")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            verified_reason: u
                .get("verified_reason")
                .and_then(|s| s.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
            description: u
                .get("description")
                .and_then(|s| s.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from),
        });
    }
    Ok(FollowingPage {
        ok: true,
        total: data.get("total_number").and_then(|t| t.as_i64()),
        next_cursor: data
            .get("next_cursor")
            .map(|c| {
                if let Some(s) = c.as_str() {
                    s.to_string()
                } else {
                    c.as_i64().map(|n| n.to_string()).unwrap_or_default()
                }
            })
            .unwrap_or_default(),
        has_filtered: data
            .get("has_filtered_attentions")
            .and_then(|f| f.as_i64())
            .unwrap_or(0)
            != 0,
        users,
        message: None,
    })
}

/// 微博官方屏蔽名单（黑名单）条目
#[derive(Debug, Clone, Serialize)]
pub struct FilteredUser {
    pub uid: String,
    pub name: String,
}

/// 拉取微博官方屏蔽名单的一页（weibo.com/ajax/setting/getFilteredUsers，cookie + XSRF）
pub async fn filtered_users(
    state: &Arc<AppState>,
    cookie: &str,
    page: u32,
) -> Result<(Vec<FilteredUser>, bool), String> {
    let mut req = state
        .http
        .get("https://weibo.com/ajax/setting/getFilteredUsers")
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .query(&[("page", page.to_string()), ("count", "20".to_string())]);
    if let Some(t) = xsrf_token(cookie) {
        req = req.header("X-XSRF-TOKEN", t);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("拉取官方屏蔽名单失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析屏蔽名单响应失败（HTTP {status}）：{e}"))?;
    let data = v.get("data").cloned().unwrap_or_else(|| v.clone());
    let users = data
        .get("users")
        .and_then(|x| x.as_array())
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for u in users {
        let uid = u
            .get("idstr")
            .or_else(|| u.get("id"))
            .and_then(|x| {
                if let Some(s) = x.as_str() {
                    Some(s.to_string())
                } else {
                    x.as_i64().map(|n| n.to_string())
                }
            })
            .unwrap_or_default();
        if uid.is_empty() {
            continue;
        }
        out.push(FilteredUser {
            uid,
            name: u
                .get("screen_name")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
        });
    }
    // total 字段存在时用它判断是否还有下一页
    let has_more = match data.get("total") {
        Some(t) if t.is_i64() => (page as i64) * 20 < t.as_i64().unwrap_or(0),
        _ => out.len() >= 20,
    };
    Ok((out, has_more))
}

/// 将含 `<br>` 的微博长文 HTML 清洗为保留换行的纯文本
fn html_to_plain_text(html: &str) -> String {
    let with_nl = html
        .replace("<br />", "\n")
        .replace("<br/>", "\n")
        .replace("<br>", "\n")
        .replace("<BR />", "\n")
        .replace("<BR/>", "\n")
        .replace("<BR>", "\n");
    let stripped = crate::mapi::strip_html(&with_nl);
    stripped
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

/// 长文全文：
/// 1. 首选 weibo.com 网页接口 /ajax/statuses/longtext?id=（返回完整纯文本 longTextContent，带 \n）；
/// 2. 次选 m.weibo.cn /statuses/extend?id=（返回完整 HTML longTextContent，保留换行后剥标签）；
/// 3. 最后回退 m.weibo.cn /statuses/show?id=。
pub async fn long_text(state: &Arc<AppState>, cookie: &str, id: &str) -> Result<String, String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("缺少微博 id".into());
    }
    let mut req = state
        .http
        .get("https://weibo.com/ajax/statuses/longtext")
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .query(&[("id", id)]);
    if let Some(t) = xsrf_token(cookie) {
        req = req.header("X-XSRF-TOKEN", t);
    }
    if let Ok(resp) = req.send().await {
        if let Ok(v) = resp.json::<Value>().await {
            if v.get("ok").and_then(|o| o.as_i64()) == Some(1) {
                if let Some(txt) = v
                    .pointer("/data/longTextContent")
                    .and_then(|s| s.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    return Ok(txt.to_string());
                }
            }
        }
    }
    // 次选回退：m.weibo.cn 长文扩展接口
    let ext_url = format!("https://m.weibo.cn/statuses/extend?id={id}");
    if let Ok(resp) = state
        .http
        .get(&ext_url)
        .header("Cookie", cookie)
        .header("Referer", "https://m.weibo.cn/")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .send()
        .await
    {
        if let Ok(v) = resp.json::<Value>().await {
            if v.get("ok").and_then(|o| o.as_i64()) == Some(1) {
                if let Some(txt) = v
                    .pointer("/data/longTextContent")
                    .and_then(|s| s.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    return Ok(html_to_plain_text(txt));
                }
            }
        }
    }
    // 最终回退：m.weibo.cn 详情接口
    let murl = format!("https://m.weibo.cn/statuses/show?id={id}");
    let resp = state
        .http
        .get(&murl)
        .header("Cookie", cookie)
        .header("Referer", "https://m.weibo.cn/")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .send()
        .await
        .map_err(|e| format!("获取全文失败：{e}"))?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析全文响应失败：{e}"))?;
    if v.get("ok").and_then(|o| o.as_i64()) == Some(1) {
        if let Some(txt) = v.pointer("/data/text").and_then(|s| s.as_str()) {
            return Ok(html_to_plain_text(txt));
        }
    }
    Err("没有拿到全文（该微博可能不是长文或已被删除）".into())
}

/// 展开转发原微博全文：优先直接用 retweeted_id 拉取；
/// 若旧缓存缺少 retweeted_id，则查外层 parent_id 详情以定位并展开原微博全文。
pub async fn retweeted_long_text(
    state: &Arc<AppState>,
    cookie: &str,
    parent_id: &str,
    retweeted_id: Option<&str>,
) -> Result<String, String> {
    if let Some(rid) = retweeted_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(full) = long_text(state, cookie, rid).await {
            return Ok(full);
        }
    }
    let detail = status_detail(state, cookie, parent_id).await?;
    if let Some(rt_text) = detail.retweeted_text.filter(|s| !s.trim().is_empty()) {
        return Ok(html_to_plain_text(&rt_text));
    }
    Err("未能获取被转发原微博的全文（原微博可能已被删除或设为仅自己可见）".into())
}

/// 获取单条微博详情（支持数字 id 或 mblogid/bid）
pub async fn status_detail(state: &Arc<AppState>, cookie: &str, id: &str) -> Result<WeiboItem, String> {
    let mut req = state
        .http
        .get("https://weibo.com/ajax/statuses/show")
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .query(&[("id", id)]);
    if let Some(t) = xsrf_token(cookie) {
        req = req.header("X-XSRF-TOKEN", t);
    }
    let resp = req.send().await.map_err(|e| format!("请求微博详情失败：{e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取微博详情响应失败（HTTP {status}）：{e}"))?;
    let v: Value = serde_json::from_str(&text).map_err(|e| format!("解析微博详情失败（HTTP {status}）：{e}"))?;

    if let Some(msg) = v.get("message").and_then(|m| m.as_str()) {
        if v.get("ok").and_then(|o| o.as_i64()) == Some(0) {
            return Err(format!("微博加载失败：{msg}"));
        }
    }
    if v.get("id").is_none() && v.get("idstr").is_none() {
        return Err("未找到该微博或无权限查看".into());
    }

    let mut item = map_weibo(&v);
    if item.is_long {
        if let Ok(full) = long_text(state, cookie, id).await {
            item.text = full;
            item.is_long = false;
        }
    }
    if item.retweeted_is_long {
        if let Some(rt_id) = item.retweeted_id.clone() {
            if let Ok(full) = long_text(state, cookie, &rt_id).await {
                item.retweeted_text = Some(full);
                item.retweeted_is_long = false;
            }
        }
    }

    Ok(item)
}

/// 识别并分类解析的链接目标
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload")]
pub enum ResolvedLink {
    /// 单条微博详情
    WeiboStatus { id: String },
    /// 用户主页
    WeiboUser { uid: Option<String>, name: Option<String> },
    /// 话题搜索
    WeiboTopic { topic: String },
    /// 外部链接或其他站内链接
    External { url: String },
}

/// 检查并按规则匹配微博站内 URL 模式
fn parse_url_pattern(raw_url: &str) -> Option<ResolvedLink> {
    let parsed = reqwest::Url::parse(raw_url).ok()?;
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    let path = parsed.path();

    // 1. 话题匹配: s.weibo.com/weibo?q=... 或带有 topic 参数
    if host.contains("weibo.com") || host.contains("weibo.cn") {
        for (k, v) in parsed.query_pairs() {
            if k == "q" || k == "topic" {
                let topic = v.trim_matches('#').trim().to_string();
                if !topic.is_empty() {
                    return Some(ResolvedLink::WeiboTopic { topic });
                }
            }
        }
    }

    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if segments.len() >= 2 {
        // 2. 用户主页: /u/:uid 或 /profile/:uid
        if (segments[0] == "u" || segments[0] == "profile") && segments[1].chars().all(|c| c.is_ascii_digit()) {
            return Some(ResolvedLink::WeiboUser { uid: Some(segments[1].to_string()), name: None });
        }
        // 3. 用户昵称: /n/:name
        if segments[0] == "n" {
            let name = percent_decode(segments[1]);
            return Some(ResolvedLink::WeiboUser { uid: None, name: Some(name) });
        }
        // 4. 单条微博: /status/:id 或 /detail/:id
        if segments[0] == "status" || segments[0] == "detail" {
            return Some(ResolvedLink::WeiboStatus { id: segments[1].to_string() });
        }
        // 5. weibo.com/:uid/:id (第一段是纯数字，第二段是数字或字母微博 id/bid)
        if host.contains("weibo.com") && segments[0].chars().all(|c| c.is_ascii_digit()) && segments[0].len() >= 6 {
            if segments[1].chars().all(|c| c.is_ascii_alphanumeric()) {
                return Some(ResolvedLink::WeiboStatus { id: segments[1].to_string() });
            }
        }
    }

    None
}

/// 解析短链或一般链接，还原其目标并判断是否为微博站内对象
pub async fn resolve_link(_state: &Arc<AppState>, raw_url: &str) -> Result<ResolvedLink, String> {
    let raw_url = raw_url.trim();
    if raw_url.is_empty() {
        return Ok(ResolvedLink::External { url: String::new() });
    }

    // 若原链接本身即为站内链接，直接解析返回，0 毫秒延时
    if let Some(r) = parse_url_pattern(raw_url) {
        return Ok(r);
    }

    if !(raw_url.starts_with("http://") || raw_url.starts_with("https://")) {
        return Ok(ResolvedLink::External { url: raw_url.to_string() });
    }

    // 建立禁用自动重定向的客户端来探查短链（t.cn 默认 302 响应 Location 头）
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36")
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;

    let mut current_url = raw_url.to_string();
    let mut hops = 0;

    while hops < 5 {
        hops += 1;
        let resp = match client.get(&current_url).send().await {
            Ok(r) => r,
            Err(_) => break,
        };

        let status = resp.status();
        if status.is_redirection() {
            if let Some(loc) = resp.headers().get("location") {
                if let Ok(loc_str) = loc.to_str() {
                    let next_url = if loc_str.starts_with("http://") || loc_str.starts_with("https://") {
                        loc_str.to_string()
                    } else if let Ok(base) = reqwest::Url::parse(&current_url) {
                        base.join(loc_str).map(|u| u.to_string()).unwrap_or_else(|_| loc_str.to_string())
                    } else {
                        loc_str.to_string()
                    };

                    current_url = next_url;
                    if let Some(r) = parse_url_pattern(&current_url) {
                        return Ok(r);
                    }
                    continue;
                }
            }
        }

        // 若返回 200 页面（如某些 visitor 中间页或 return_url）
        if status.is_success() {
            if let Ok(body) = resp.text().await {
                if let Some(pos) = body.find("return_url = \"") {
                    let rest = &body[pos + "return_url = \"".len()..];
                    if let Some(end) = rest.find('\"') {
                        let target = &rest[..end];
                        if let Some(r) = parse_url_pattern(target) {
                            return Ok(r);
                        }
                    }
                }
                if let Some(pos) = body.find("url=https%3A%2F%2F") {
                    let rest = &body[pos + 4..];
                    let end = rest.find('&').unwrap_or(rest.len());
                    let decoded = percent_decode(&rest[..end]);
                    if let Some(r) = parse_url_pattern(&decoded) {
                        return Ok(r);
                    }
                }
            }
        }
        break;
    }

    if let Some(r) = parse_url_pattern(&current_url) {
        Ok(r)
    } else {
        Ok(ResolvedLink::External { url: current_url })
    }
}

/// 微博热搜条目
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HotSearchItem {
    pub word: String,
    pub note: String,
    pub num: i64,
    pub label: String,
    pub rank: usize,
}

/// 微博实时热搜榜（weibo.com/ajax/side/hotSearch，免登录也能用，带 cookie 更稳）
pub async fn hot_search(state: &Arc<AppState>, cookie: &str) -> Result<Vec<HotSearchItem>, String> {
    let mut req = state
        .http
        .get("https://weibo.com/ajax/side/hotSearch")
        .header("Referer", "https://weibo.com/")
        .header(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        )
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*");
    if !cookie.is_empty() {
        req = req.header("Cookie", cookie);
        if let Some(t) = xsrf_token(cookie) {
            req = req.header("X-XSRF-TOKEN", t);
        }
    }
    let resp = req.send().await.map_err(|e| format!("拉取热搜失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析热搜失败（HTTP {status}）：{e}"))?;
    let arr = v
        .pointer("/data/realtime")
        .and_then(|r| r.as_array())
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for item in arr {
        // 过滤广告 / 置顶商业推广
        if item.get("is_ad").and_then(|x| x.as_i64()).unwrap_or(0) == 1
            || item.get("ad_channel").and_then(|x| x.as_i64()).unwrap_or(0) == 1
        {
            continue;
        }
        let word = item
            .get("word")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if word.is_empty() {
            continue;
        }
        let note = item
            .get("note")
            .and_then(|s| s.as_str())
            .unwrap_or(&word)
            .trim()
            .to_string();
        let num = item.get("num").and_then(|n| n.as_i64()).unwrap_or(0);
        let label = item
            .get("label_name")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let rank = out.len() + 1;
        out.push(HotSearchItem {
            word,
            note,
            num,
            label,
            rank,
        });
        if out.len() >= 30 {
            break;
        }
    }
    Ok(out)
}

/// 微博 PC 发现/热门信息流（weibo.com/ajax/feed/hottimeline）
pub async fn discover_feed_web(
    state: &Arc<AppState>,
    cookie: &str,
    group_id: &str,
    container_id: &str,
    max_id: u32,
) -> Result<Vec<WeiboItem>, String> {
    let mut req = state
        .http
        .get("https://weibo.com/ajax/feed/hottimeline")
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        )
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .query(&[
            ("since_id", "0".to_string()),
            ("refresh", if max_id == 0 { "0" } else { "2" }.to_string()),
            ("group_id", group_id.to_string()),
            ("containerid", container_id.to_string()),
            ("extparam", "discover|new_feed".to_string()),
            ("max_id", max_id.to_string()),
            ("count", "15".to_string()),
        ]);
    if let Some(t) = xsrf_token(cookie) {
        req = req.header("X-XSRF-TOKEN", t);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("拉取推荐流失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析推荐流失败（HTTP {status}）：{e}"))?;
    let statuses = v
        .get("statuses")
        .and_then(|s| s.as_array())
        .or_else(|| v.pointer("/data/statuses").and_then(|s| s.as_array()))
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for s in &statuses {
        if !s.is_object() {
            continue;
        }
        // 过滤推广广告
        if s.get("promotion").is_some()
            || s.get("ad_state").and_then(|x| x.as_i64()).unwrap_or(0) != 0
        {
            continue;
        }
        let item = map_weibo(s);
        if !item.id.is_empty() {
            out.push(item);
        }
    }
    Ok(out)
}
