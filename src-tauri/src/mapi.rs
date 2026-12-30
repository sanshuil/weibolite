//! m.weibo.cn 移动端 web API：时间线 + 发博（cookie 登录，无需 OAuth）。
//!
//! 端点已于 2026-11 用 weibo.com cookie 实测验证，详见 docs/ENDPOINTS.md。

use crate::state::AppState;
use crate::weibo::WeiboItem;
use serde_json::Value;
use std::sync::Arc;

pub const BASE: &str = "https://m.weibo.cn";
/// m.weibo.cn 对 UA 敏感，用移动端 iPhone UA
pub const MOBILE_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1";

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// m.weibo.cn 有时会把 JSON 再做一次字符串编码（双重编码），这里做宽容解析
fn parse_loose_json(text: &str) -> Result<Value, String> {
    let t = text.trim();
    if let Ok(v) = serde_json::from_str::<Value>(t) {
        return Ok(v);
    }
    // 双重编码兜底：解析出来是字符串再 parse 一次
    if let Ok(s) = serde_json::from_str::<String>(t) {
        if let Ok(v) = serde_json::from_str::<Value>(s.trim()) {
            return Ok(v);
        }
    }
    Err(format!(
        "响应不是合法 JSON：{}",
        t.chars().take(80).collect::<String>()
    ))
}

async fn m_get(
    state: &Arc<AppState>,
    cookie: &str,
    path: &str,
    params: &[(&str, String)],
) -> Result<Value, String> {
    let url = format!("{BASE}{path}");
    let mut req = state
        .http
        .get(&url)
        .header("Cookie", cookie)
        .header("User-Agent", MOBILE_UA)
        .header("Referer", BASE)
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*");
    for (k, v) in params {
        req = req.query(&[(k, v)]);
    }
    let resp = req.send().await.map_err(|e| format!("网络请求失败：{e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败（HTTP {status}）：{e}"))?;
    parse_loose_json(&text)
        .map_err(|e| format!("解析响应失败（HTTP {status}）：{e}。通常是 cookie 失效或接口改版"))
}

/// 登录信息：返回 (st, uid)。st 是发微博等写操作的必带令牌。
pub async fn login_st(state: &Arc<AppState>, cookie: &str) -> Result<(String, String), String> {
    let v = m_get(state, cookie, "/api/config", &[("t", now_ms().to_string())]).await?;
    let data = v.get("data").ok_or("config 响应缺少 data 字段")?;
    let login = data
        .get("login")
        .and_then(|l| {
            if l.is_boolean() {
                l.as_bool()
            } else {
                l.as_i64().map(|n| n == 1)
            }
        })
        .unwrap_or(false);
    if !login {
        return Err("cookie 已失效（未登录），请到设置页重新粘贴网页 cookie".into());
    }
    let st = data
        .get("st")
        .and_then(|s| s.as_str())
        .unwrap_or_default()
        .to_string();
    let uid = match data.get("uid") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    if st.is_empty() {
        return Err("config 响应缺少 st 字段".into());
    }
    Ok((st, uid))
}

/// 当前登录用户 uid（带会话内缓存，并回填到持久化配置）
pub async fn my_uid(state: &Arc<AppState>) -> Result<String, String> {
    if let Some(uid) = state
        .uid_cache
        .read()
        .ok()
        .and_then(|c| c.clone())
    {
        return Ok(uid);
    }
    let cookie = state.cfg().cookie;
    let (_, uid) = login_st(state, &cookie).await?;
    if let Ok(mut w) = state.uid_cache.write() {
        *w = Some(uid.clone());
    }
    // 回填到配置（前端与 Agent 都能直接读到）
    if let Ok(mut cfg) = state.config.write() {
        cfg.uid = uid.clone();
    }
    let _ = state.save();
    Ok(uid)
}

/// 关注流时间线：GET /feed/friends?page=N（网页版结构 data.statuses，
/// 按时间倒序、只含关注的人；102803 那个其实是「热门推荐」不要用）。
/// 返回 (条目列表, 下一页页码字符串；空串表示没有更多)
pub async fn home_timeline(state: &Arc<AppState>, page: u32) -> Result<(Vec<WeiboItem>, String), String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页填写".into());
    }
    let params: Vec<(&str, String)> = vec![("page", page.to_string())];
    let v = m_get(state, &cookie, "/feed/friends", &params).await?;
    if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
        // ok:-100 带 passport url → 登录已过期，给用户明确指引
        if v.get("ok").and_then(|o| o.as_i64()) == Some(-100)
            || v.get("url").and_then(|u| u.as_str()).is_some_and(|u| u.contains("passport"))
        {
            return Err("微博登录已过期，请到「设置」页点「一键登录微博」重新登录".into());
        }
        let head: String = v.to_string().chars().take(120).collect();
        return Err(format!("时间线接口返回异常：{head}"));
    }
    let mut items = Vec::new();
    if let Some(statuses) = v.pointer("/data/statuses").and_then(|s| s.as_array()) {
        for s in statuses {
            if s.is_object() {
                items.push(map_mblog(s));
            }
        }
    }
    let next = if items.is_empty() {
        String::new()
    } else {
        (page + 1).to_string()
    };
    Ok((items, next))
}

/// 递归收集 cards / card_group 里的 mblog（跳过广告与推广卡片）
fn collect_mblogs(node: &Value, out: &mut Vec<WeiboItem>) {
    if let Some(arr) = node.as_array() {
        for c in arr {
            collect_mblogs(c, out);
        }
        return;
    }
    let Some(obj) = node.as_object() else { return };
    // 广告/推广卡片直接丢弃
    if obj.get("promotion").is_some() || obj.get("mblog").and_then(|m| m.get("promotion")).is_some() {
        return;
    }
    if let Some(m) = obj.get("mblog").filter(|m| m.is_object()) {
        out.push(map_mblog(m));
        return;
    }
    if let Some(g) = obj.get("card_group") {
        collect_mblogs(g, out);
    }
}

/// 从微博节点提取图片列表（兼容移动端与网页版结构：pics 数组、pic_ids + pic_infos、pic_urls）
pub fn extract_pics(node: &Value) -> Vec<String> {
    // 1. 优先尝试 pics 数组（m.weibo.cn 标配）
    if let Some(arr) = node.get("pics").and_then(|p| p.as_array()) {
        let list: Vec<String> = arr
            .iter()
            .filter_map(|p| {
                // 优先取 orj360 / url（缩略图加载更快，不卡顿）
                let u = p
                    .get("url")
                    .and_then(|u| u.as_str())
                    .or_else(|| p.get("large").and_then(|l| l.get("url")).and_then(|u| u.as_str()))
                    .unwrap_or("");
                let u = crate::weibo::normalize_pic(u);
                if u.is_empty() { None } else { Some(u) }
            })
            .collect();
        if !list.is_empty() {
            return list;
        }
    }

    // 2. 尝试 pic_infos（可能配合 pic_ids 数组保序）
    if let Some(map) = node.get("pic_infos").and_then(|p| p.as_object()) {
        let mut list = Vec::new();
        // 优先按 pic_ids 的顺序提取，确保九宫格顺序绝对正确
        if let Some(pids) = node.get("pic_ids").and_then(|ids| ids.as_array()) {
            for id_val in pids {
                let Some(pid) = id_val.as_str() else { continue };
                if let Some(pv) = map.get(pid) {
                    let u = pv
                        .get("bmiddle")
                        .and_then(|b| b.get("url"))
                        .and_then(|u| u.as_str())
                        .or_else(|| pv.get("orj360").and_then(|o| o.get("url")).and_then(|u| u.as_str()))
                        .or_else(|| pv.get("middle").and_then(|m| m.get("url")).and_then(|u| u.as_str()))
                        .or_else(|| pv.get("url").and_then(|u| u.as_str()))
                        .or_else(|| pv.get("large").and_then(|l| l.get("url")).and_then(|u| u.as_str()))
                        .unwrap_or("");
                    let u = crate::weibo::normalize_pic(u);
                    if !u.is_empty() {
                        list.push(u);
                    }
                }
            }
        }
        // 如果没有 pic_ids 或按 pic_ids 没取到，兜底遍历 map
        if list.is_empty() {
            for (_pid, pv) in map {
                let u = pv
                    .get("bmiddle")
                    .and_then(|b| b.get("url"))
                    .and_then(|u| u.as_str())
                    .or_else(|| pv.get("orj360").and_then(|o| o.get("url")).and_then(|u| u.as_str()))
                    .or_else(|| pv.get("middle").and_then(|m| m.get("url")).and_then(|u| u.as_str()))
                    .or_else(|| pv.get("url").and_then(|u| u.as_str()))
                    .or_else(|| pv.get("large").and_then(|l| l.get("url")).and_then(|u| u.as_str()))
                    .unwrap_or("");
                let u = crate::weibo::normalize_pic(u);
                if !u.is_empty() {
                    list.push(u);
                }
            }
        }
        if !list.is_empty() {
            return list;
        }
    }

    // 3. 兜底 weibo.com 的 pic_urls
    if let Some(arr) = node.get("pic_urls").and_then(|p| p.as_array()) {
        let list: Vec<String> = arr
            .iter()
            .filter_map(|p| {
                let u = p
                    .get("thumbnail_pic")
                    .and_then(|s| s.as_str())
                    .or_else(|| p.get("original_pic").and_then(|s| s.as_str()))
                    .unwrap_or("");
                let u = crate::weibo::normalize_pic(u);
                if u.is_empty() { None } else { Some(u) }
            })
            .collect();
        if !list.is_empty() {
            return list;
        }
    }

    Vec::new()
}

/// 提取微博中的原生视频播放地址与封面图
pub fn extract_video(node: &Value) -> (Option<String>, Option<String>) {
    // 1. page_info.media_info
    if let Some(pi) = node.get("page_info") {
        let mi = pi.get("media_info");
        let stream = mi.and_then(|m| {
            m.get("stream_url_hd")
                .or_else(|| m.get("stream_url"))
                .or_else(|| m.get("mp4_hd_url"))
                .or_else(|| m.get("mp4_sd_url"))
                .or_else(|| m.get("h265_mp4_hd"))
                .and_then(|s| s.as_str())
                .or_else(|| {
                    m.pointer("/playback_list/0/play_info/url")
                        .and_then(|s| s.as_str())
                })
        });
        if let Some(url) = stream {
            let cover = pi
                .pointer("/page_pic/url")
                .or_else(|| pi.get("page_pic"))
                .and_then(|s| s.as_str())
                .map(|s| crate::weibo::normalize_pic(s));
            return (Some(url.to_string()), cover);
        }
    }
    // 2. 直接 media_info 根节点
    if let Some(mi) = node.get("media_info") {
        let stream = mi
            .get("stream_url_hd")
            .or_else(|| mi.get("stream_url"))
            .or_else(|| mi.get("mp4_hd_url"))
            .or_else(|| mi.get("mp4_sd_url"))
            .and_then(|s| s.as_str());
        if let Some(url) = stream {
            return (Some(url.to_string()), None);
        }
    }
    (None, None)
}

/// 把 m.weibo.cn 的 mblog JSON 映射为通用 WeiboItem
fn map_mblog(w: &Value) -> WeiboItem {
    let user = w.get("user").cloned().unwrap_or(Value::Null);
    let raw = w.get("raw_text").and_then(|s| s.as_str()).unwrap_or("");
    let text = if !raw.is_empty() {
        raw.to_string()
    } else {
        strip_html(w.get("text").and_then(|s| s.as_str()).unwrap_or(""))
    };
    let pics = extract_pics(w);
    let (video_url, video_cover) = extract_video(w);
    let rt = w.get("retweeted_status").filter(|v| v.is_object());
    let retweeted_pics = rt.map(extract_pics).unwrap_or_default();
    let (retweeted_video_url, retweeted_video_cover) = match rt {
        Some(r) => extract_video(r),
        None => (None, None),
    };
    // 长文判断：isLongText 标志，或正文尾巴带「全文」截断锚点
    let is_long = w.get("isLongText").and_then(|b| b.as_bool()).unwrap_or(false)
        || crate::weibo::is_truncated(&text, false);
    let pick_s = |v: &Value, keys: &[&str]| -> String {
        for k in keys {
            if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
                if !s.is_empty() {
                    return s.to_string();
                }
            }
            if let Some(n) = v.get(*k).and_then(|x| x.as_i64()) {
                return n.to_string();
            }
        }
        String::new()
    };
    let retweeted_id = rt
        .map(|r| pick_s(r, &["idstr", "id", "mid", "mblogid", "bid"]))
        .filter(|s| !s.is_empty());
    let raw_rt_text = rt.and_then(|r| {
        r.get("raw_text")
            .and_then(|s| s.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| {
                r.get("text")
                    .and_then(|s| s.as_str())
                    .map(|t| strip_html(t))
            })
    });
    let retweeted_is_long = rt
        .map(|r| {
            r.get("isLongText").and_then(|b| b.as_bool()).unwrap_or(false)
                || raw_rt_text
                    .as_deref()
                    .map(|t| crate::weibo::is_truncated(t, false))
                    .unwrap_or(false)
        })
        .unwrap_or(false);
    let retweeted_text = raw_rt_text.map(|t| crate::weibo::strip_truncate_tail(&t));
    WeiboItem {
        id: pick_s(w, &["id", "mid", "bid"]),
        text: crate::weibo::strip_truncate_tail(&text),
        is_long,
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
            .get("avatar_hd")
            .and_then(|s| s.as_str())
            .or_else(|| user.get("profile_image_url").and_then(|s| s.as_str()))
            .unwrap_or("")
            .to_string(),
        created_at: pick_s(w, &["created_at"]),
        reposts: w.get("reposts_count").and_then(|c| c.as_i64()).unwrap_or(0),
        comments: w.get("comments_count").and_then(|c| c.as_i64()).unwrap_or(0),
        attitudes: w.get("attitudes_count").and_then(|c| c.as_i64()).unwrap_or(0),
        pics,
        retweeted_pics,
        video_url,
        video_cover,
        retweeted_id,
        retweeted_text,
        retweeted_is_long,
        retweeted_user: rt
            .and_then(|r| r.pointer("/user/screen_name"))
            .and_then(|s| s.as_str())
            .map(String::from),
        retweeted_user_id: rt
            .and_then(|r| {
                r.pointer("/user/idstr")
                    .or_else(|| r.pointer("/user/id"))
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

/// 去掉微博正文里的 HTML 标签（保留文本）
pub fn strip_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.trim().to_string()
}

/// 发一条微博（自动取 st）
pub async fn update_status(state: &Arc<AppState>, text: &str) -> Result<Value, String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页填写".into());
    }
    let (st, _) = login_st(state, &cookie).await?;
    let resp = state
        .http
        .post(format!("{BASE}/api/statuses/update"))
        .header("Cookie", &cookie)
        .header("User-Agent", MOBILE_UA)
        .header("Referer", format!("{BASE}/compose"))
        .header("X-Requested-With", "XMLHttpRequest")
        .form(&[("content", text), ("st", &st)])
        .send()
        .await
        .map_err(|e| format!("网络请求失败：{e}"))?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败：{e}"))?;
    if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
        let msg = v
            .get("msg")
            .and_then(|m| m.as_str())
            .unwrap_or("未知错误");
        return Err(format!("发布失败：{msg}"));
    }
    Ok(v)
}

// ---------- 搜索与互动（点赞 / 评论 / 关注） ----------

/// 带统一头的 m.weibo.cn POST（自动取 st），返回解析后的 JSON
async fn m_post_st(
    state: &Arc<AppState>,
    path: &str,
    form: &[(&str, String)],
) -> Result<Value, String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页填写".into());
    }
    let (st, _) = login_st(state, &cookie).await?;
    let resp = state
        .http
        .post(format!("{BASE}{path}"))
        .header("Cookie", &cookie)
        .header("User-Agent", MOBILE_UA)
        .header("Referer", BASE)
        .header("X-Requested-With", "XMLHttpRequest")
        .form(form)
        .query(&[("st", st)])
        .send()
        .await
        .map_err(|e| format!("网络请求失败：{e}"))?;
    let status = resp.status();
    let v: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析响应失败（HTTP {status}）：{e}"))?;
    if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
        let msg = v.get("msg").and_then(|m| m.as_str()).unwrap_or("未知错误");
        return Err(format!("操作失败：{msg}"));
    }
    Ok(v)
}

/// 搜索微博（containerid=100103type=1&q=<关键词>，page 翻页）
pub async fn search(
    state: &Arc<AppState>,
    keyword: &str,
    page: u32,
) -> Result<Vec<WeiboItem>, String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页填写".into());
    }
    let cid = format!("100103type=1&q={keyword}");
    let params: Vec<(&str, String)> = vec![
        ("containerid", cid),
        ("page", page.to_string()),
        ("t", now_ms().to_string()),
    ];
    let v = m_get(state, &cookie, "/api/container/getIndex", &params).await?;
    if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
        let head: String = v.to_string().chars().take(120).collect();
        return Err(format!("搜索接口返回异常：{head}"));
    }
    let mut items = Vec::new();
    if let Some(cards) = v.pointer("/data/cards") {
        collect_mblogs(cards, &mut items);
    }
    // 搜索结果按接口原序返回即可（已是相关性排序）
    Ok(items)
}

/// 推荐 / 发现信息流（支持频道切换与分页；优先 PC hottimeline，失败自动回退 m.weibo.cn 102803）
pub async fn discover_feed(
    state: &Arc<AppState>,
    category: &str,
    page: u32,
) -> Result<Vec<WeiboItem>, String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页填写".into());
    }
    // 频道映射：(PC group_id, 移动端 containerid)
    let (group_id, cid) = match category {
        "tech" => ("1028032088", "102803_ctg1_2088_-_ctg1_2088"),
        "finance" => ("1028034288", "102803_ctg1_4288_-_ctg1_4288"),
        "digital" => ("1028035088", "102803_ctg1_5088_-_ctg1_5088"),
        "social" => ("1028034188", "102803_ctg1_4188_-_ctg1_4188"),
        "funny" => ("1028034388", "102803_ctg1_4388_-_ctg1_4388"),
        _ => ("102803", "102803"),
    };

    // 1. 优先走 weibo.com/ajax/feed/hottimeline（内容更新快、结构完整）
    if let Ok(list) = crate::weibo::discover_feed_web(
        state,
        &cookie,
        group_id,
        cid,
        page.saturating_sub(1),
    )
    .await
    {
        if !list.is_empty() {
            return Ok(list);
        }
    }

    // 2. 回退 m.weibo.cn /api/container/getIndex?containerid=102803...
    let params: Vec<(&str, String)> = vec![
        ("containerid", cid.to_string()),
        ("openApp", "0".to_string()),
        ("page", page.to_string()),
        ("t", now_ms().to_string()),
    ];
    let v = m_get(state, &cookie, "/api/container/getIndex", &params).await?;
    if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
        if v.get("ok").and_then(|o| o.as_i64()) == Some(-100) {
            return Err("微博登录已过期，请到「设置」页重新登录".into());
        }
        let head: String = v.to_string().chars().take(120).collect();
        return Err(format!("推荐流接口返回异常：{head}"));
    }
    let mut items = Vec::new();
    if let Some(cards) = v.pointer("/data/cards") {
        collect_mblogs(cards, &mut items);
    }
    Ok(items)
}

/// 点赞一条微博
pub async fn like(state: &Arc<AppState>, id: &str) -> Result<(), String> {
    m_post_st(state, "/api/attitudes/create", &[("id", id.to_string())])
        .await
        .map(|_| ())
}

/// 评论一条微博（即「回复」）
pub async fn comment(state: &Arc<AppState>, id: &str, text: &str) -> Result<(), String> {
    m_post_st(
        state,
        "/api/comments/create",
        &[("id", id.to_string()), ("comment", text.to_string())],
    )
    .await
    .map(|_| ())
}

/// 关注 / 取关
pub async fn set_follow(state: &Arc<AppState>, uid: &str, follow: bool) -> Result<(), String> {
    let path = if follow {
        "/api/friendships/create"
    } else {
        "/api/friendships/destroy"
    };
    m_post_st(state, path, &[("uid", uid.to_string())])
        .await
        .map(|_| ())
}

/// 用户主页资料（/api/container/getIndex?type=uid&value=<uid> 的 userInfo）
#[derive(Debug, Clone, serde::Serialize)]
pub struct UserProfile {
    pub uid: String,
    pub screen_name: String,
    pub avatar: String,
    pub cover: String,
    pub description: String,
    pub verified_reason: String,
    /// 三个计数接口直接给「4825.4万」这类格式化字符串，原样透传展示
    pub statuses_count: String,
    pub followers_count: String,
    pub follow_count: String,
    /// 我是否已关注 TA / TA 是否关注我
    pub following: bool,
    pub followed_me: bool,
}

/// 从最终跳转 URL 里抠 uid（/u/123、uid=123、/profile/123 都出现过）
fn extract_uid_from_url(url: &str) -> Option<String> {
    for key in ["/u/", "uid=", "/profile/"] {
        if let Some(pos) = url.find(key) {
            let rest = &url[pos + key.len()..];
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() {
                return Some(digits);
            }
        }
    }
    None
}

/// 昵称 → uid：通过 m.weibo.cn/n/<昵称> 的 302 跳转解析（@提及里只有昵称没有 uid）。
/// 2026-12 起不带登录 Cookie 请求 m.weibo.cn/n/ 会被 302 踢到访客验证页
/// （visitor.passport.weibo.cn），拿不到 /u/ 跳转，所以必须带上登录 Cookie。
pub async fn resolve_user_by_name(state: &Arc<AppState>, name: &str) -> Result<String, String> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(
                "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) \
                 AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
            )
            .build()
            .expect("failed to build http client")
    });
    let cookie = state.cfg().web_cookie().to_string();
    // path_segments 逐段编码（昵称可含中文/空格/特殊字符）
    let mut url = reqwest::Url::parse("https://m.weibo.cn/n/").map_err(|e| e.to_string())?;
    url.path_segments_mut()
        .map_err(|_| "URL 路径解析失败".to_string())?
        .push(name);
    let mut req = client.get(url);
    if !cookie.is_empty() {
        req = req.header("Cookie", &cookie);
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    let final_url = resp.url().to_string();
    if let Some(uid) = extract_uid_from_url(&final_url) {
        return Ok(uid);
    }
    // 兜底：部分响应不跳转而是渲染页，页面 config 里带 "id":"123456"
    let body = resp.text().await.unwrap_or_default();
    if let Some(pos) = body.find("\"id\":\"") {
        let rest = &body[pos + 6..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            return Ok(digits);
        }
    }
    if final_url.contains("visitor") {
        return Err("微博登录已过期，请到「设置」页重新登录后重试".into());
    }
    Err(format!("未能从 {final_url} 解析出用户 uid"))
}

/// 数值或字符串都转成展示用字符串（粉丝数常是「4825.4万」）
fn count_str(v: &Value, key: &str) -> String {
    match v.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

/// 用户主页一页：
///   profile 阶段：getIndex?type=uid&value=<uid>（带 userInfo）
///   微博列表：  getIndex?type=uid&value=<uid>&containerid=107603<uid>[&since_id=<…>]
/// 返回 (profile——仅首页有, 微博列表, 下一页 since_id——空串即没有更多)
pub async fn user_page(
    state: &Arc<AppState>,
    uid: &str,
    since_id: &str,
) -> Result<(Option<UserProfile>, Vec<WeiboItem>, String), String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页登录".into());
    }
    if uid.is_empty() {
        return Err("缺少用户 uid".into());
    }
    let (profile, items, next) = if since_id.is_empty() {
        // 第一次：拉资料 + 第一页微博
        let v = m_get(
            state,
            &cookie,
            "/api/container/getIndex",
            &[("type", "uid".into()), ("value", uid.to_string())],
        )
        .await?;
        if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
            let head: String = v.to_string().chars().take(120).collect();
            return Err(format!("用户主页接口返回异常：{head}"));
        }
        let profile = v.pointer("/data/userInfo").map(|u| UserProfile {
            uid: uid.to_string(),
            screen_name: u
                .get("screen_name")
                .and_then(|s| s.as_str())
                .unwrap_or("(未知用户)")
                .to_string(),
            avatar: u
                .get("avatar_hd")
                .and_then(|s| s.as_str())
                .or_else(|| u.get("profile_image_url").and_then(|s| s.as_str()))
                .unwrap_or("")
                .to_string(),
            cover: u
                .get("cover_image_phone")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            description: u
                .get("description")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            verified_reason: u
                .get("verified_reason")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string(),
            statuses_count: count_str(u, "statuses_count"),
            followers_count: count_str(u, "followers_count"),
            follow_count: count_str(u, "follow_count"),
            following: u.get("following").and_then(|f| f.as_bool()).unwrap_or(false),
            followed_me: u.get("follow_me").and_then(|f| f.as_bool()).unwrap_or(false),
        });
        // 资料响应通常不带微博卡片，紧接着拉微博列表第一页
        let v2 = m_get(
            state,
            &cookie,
            "/api/container/getIndex",
            &[
                ("type", "uid".into()),
                ("value", uid.to_string()),
                ("containerid", format!("107603{uid}")),
            ],
        )
        .await?;
        let mut items = Vec::new();
        if v2.get("ok").and_then(|o| o.as_i64()) == Some(1) {
            if let Some(cards) = v2.pointer("/data/cards") {
                collect_mblogs(cards, &mut items);
            }
        }
        let next = v2
            .pointer("/data/cardlistInfo/since_id")
            .map(|s| match s {
                Value::String(x) => x.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        (profile, items, next)
    } else {
        // 翻页：只拉微博列表
        let v = m_get(
            state,
            &cookie,
            "/api/container/getIndex",
            &[
                ("type", "uid".into()),
                ("value", uid.to_string()),
                ("containerid", format!("107603{uid}")),
                ("since_id", since_id.to_string()),
            ],
        )
        .await?;
        if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
            let head: String = v.to_string().chars().take(120).collect();
            return Err(format!("用户主页接口返回异常：{head}"));
        }
        let mut items = Vec::new();
        if let Some(cards) = v.pointer("/data/cards") {
            collect_mblogs(cards, &mut items);
        }
        let next = v
            .pointer("/data/cardlistInfo/since_id")
            .map(|s| match s {
                Value::String(x) => x.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        (None, items, next)
    };
    Ok((profile, items, next))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CommentItem {
    pub id: String,
    pub user_name: String,
    /// 评论者 uid（点击进 TA 主页）
    pub user_id: String,
    pub avatar: String,
    pub text: String,
    pub created_at: String,
    pub likes: i64,
}

/// 读取一条微博的评论（第一页，热门流）
pub async fn comments_hotflow(
    state: &Arc<AppState>,
    id: &str,
) -> Result<Vec<CommentItem>, String> {
    let cookie = state.cfg().cookie;
    if cookie.is_empty() {
        return Err("尚未配置网页 cookie，请先到设置页填写".into());
    }
    let v = m_get(
        state,
        &cookie,
        "/api/comments/hotflow",
        &[
            ("id", id.to_string()),
            ("mid", id.to_string()),
            ("max_id_type", "0".into()),
        ],
    )
    .await?;
    if v.get("ok").and_then(|o| o.as_i64()) != Some(1) {
        let head: String = v.to_string().chars().take(120).collect();
        return Err(format!("评论接口返回异常：{head}"));
    }
    // 接口返回形态有两种：新 {ok,data:[...]}（data 直接是数组）、旧 {ok,data:{data:[...]}}，都兼容
    let arr = match v.get("data") {
        Some(Value::Array(a)) => a.clone(),
        _ => v
            .pointer("/data/data")
            .and_then(|d| d.as_array())
            .cloned()
            .unwrap_or_default(),
    };
    // 评论 id / 用户 id 现在多为 JSON 数字（idstr 字段已消失），数字与字符串都接住
    fn id_str(v: &Value) -> String {
        if let Some(s) = v.as_str() {
            s.to_string()
        } else if let Some(n) = v.as_u64() {
            n.to_string()
        } else if let Some(n) = v.as_i64() {
            n.to_string()
        } else {
            String::new()
        }
    }
    Ok(arr
        .iter()
        .map(|c| {
            let user = c.get("user").cloned().unwrap_or(Value::Null);
            CommentItem {
                id: c
                    .get("idstr")
                    .or_else(|| c.get("id"))
                    .map(id_str)
                    .unwrap_or_default(),
                user_name: user
                    .get("screen_name")
                    .and_then(|s| s.as_str())
                    .unwrap_or("(匿名)")
                    .to_string(),
                user_id: user
                    .get("idstr")
                    .or_else(|| user.get("id"))
                    .map(id_str)
                    .unwrap_or_default(),
                avatar: user
                    .get("profile_image_url")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_string(),
                text: strip_html(c.get("text").and_then(|s| s.as_str()).unwrap_or("")),
                created_at: c
                    .get("created_at")
                    .and_then(|s| s.as_str())
                    .unwrap_or("")
                    .to_string(),
                likes: c.get("like_count").and_then(|n| n.as_i64()).unwrap_or(0),
            }
        })
        .collect())
}
