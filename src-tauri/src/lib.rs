mod agent;
mod archive;
mod jike;
mod mapi;
mod state;
mod webdm;
mod weibo;

use state::{AppState, Config};
use std::sync::Arc;
use tauri::Manager;

/// 合并 cookie 串：base 里已有的名字保持不变，extra 里 base 缺的名字补进去。
/// 用于把 pc 域抓到的 SUB（wap 域 httpOnly 抓不到）补进 wap cookie。
fn merge_cookies(base: &str, extra: &str) -> String {
    let has = |s: &str, name: &str| {
        s.split(';').any(|p| {
            p.trim()
                .split_once('=')
                .map(|(k, _)| k.trim() == name)
                .unwrap_or(false)
        })
    };
    let mut out = base.trim().to_string();
    for pair in extra.split(';') {
        let pair = pair.trim();
        if pair.is_empty() {
            continue;
        }
        if let Some((name, _)) = pair.split_once('=') {
            let name = name.trim();
            if !name.is_empty() && !has(&out, name) {
                if !out.is_empty() {
                    out.push_str("; ");
                }
                out.push_str(pair);
            }
        }
    }
    out
}

// ---------- Tauri 命令 ----------

#[tauri::command]
fn get_config(state: tauri::State<Arc<AppState>>) -> Config {
    state.cfg()
}

#[tauri::command]
fn save_config(state: tauri::State<Arc<AppState>>, config: Config) -> Result<(), String> {
    *state.config.write().map_err(|e| e.to_string())? = config;
    state.save()
}

/// 打开一个内嵌微博登录窗口；登录成功后从 webview 的 cookie store
/// 直接读取 cookie（`cookies_for_url` 能拿到 httpOnly 的 SUB，
/// document.cookie 是抓不到的），存入配置并关闭窗口。
///
/// 两阶段（m.weibo.cn 会话与 weibo.com 会话是独立的）：
/// 1. 打开 m.weibo.cn 登录入口，登录后 wap 域出现 SUB；
/// 2. 自动跳转 weibo.com 走 SSO，pc 域出现 SUB；
/// 两域 cookie 全部合并存进唯一的 `cookie` 字段（时间线/发博/私信/群聊/@我共用）。
#[tauri::command]
async fn open_login_window(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    use tauri::WebviewUrl;

    // 已有登录窗口就聚焦它
    if let Some(w) = app.get_webview_window("login") {
        let _ = w.set_focus();
        return Ok(());
    }

    // m.weibo.cn 的登录入口（未登录时会展示登录表单/二维码）
    let url: tauri::Url = "https://passport.weibo.com/sso/signin?entry=wapsso&source=wapssowb&url=https%3A%2F%2Fm.weibo.cn%2F"
        .parse()
        .map_err(|e| format!("解析登录地址失败：{e}"))?;

    let win = tauri::WebviewWindowBuilder::new(&app, "login", WebviewUrl::External(url))
        .title("登录微博（手机版） · 登录成功后自动保存")
        .inner_size(430.0, 620.0)
        .build()
        .map_err(|e| format!("打开登录窗口失败：{e}"))?;
    // 不再无条件清 cookie：先尝试校验（若 webview 里已有有效会话可免扫码），
    // 校验失败才清空并重新加载登录页（见轮询里的 reset_once）。

    // wry 的 cookies_for_url 有 domain 精确匹配 bug（Domain=.weibo.cn ≠ m.weibo.cn，全被过滤），
    // on_web_resource_request 对外部 URL 不触发 → 用 win.cookies() 全量读取后自己按域分组。
    fn cookies_by_domain(
        cs: &[tauri::webview::Cookie<'static>],
    ) -> (
        std::collections::HashMap<String, String>,
        std::collections::HashMap<String, String>,
    ) {
        let mut wap = std::collections::HashMap::new();
        let mut pc = std::collections::HashMap::new();
        for c in cs {
            let dom = c.domain().unwrap_or("").trim_start_matches('.');
            let v = c.value().to_string();
            if v.is_empty() {
                continue;
            }
            let name = c.name().to_string();
            if dom == "weibo.cn" || dom.ends_with(".weibo.cn") {
                wap.insert(name, v);
            } else if dom == "weibo.com" || dom.ends_with(".weibo.com") {
                // api.weibo.com / passport.weibo.com 的 cookie 也落在这组
                pc.insert(name, v);
            }
        }
        (wap, pc)
    }
    fn map_cookie_string(m: &std::collections::HashMap<String, String>) -> String {
        m.iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    let st = state.inner().clone();
    let app2 = app.clone();
    let login_url_str = "https://passport.weibo.com/sso/signin?entry=wapsso&source=wapssowb&url=https%3A%2F%2Fm.weibo.cn%2F";
    tauri::async_runtime::spawn(async move {
        let mut wap_cookie = String::new();
        let mut pc_cookie = String::new();
        let mut wap_uid = String::new();
        let mut reset_once = false; // 死会话只清一次并重载登录页
        // 最多轮询 10 分钟（两阶段：wap 登录 + pc SSO）
        for tick in 0..600u32 {
            tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
            if win.title().is_err() {
                // 窗口已被用户关闭：也要通知前端复位按钮状态
                use tauri::Emitter;
                let _ = app2.emit(
                    "login-done",
                    serde_json::json!({"ok": false, "uid": "", "error": "登录窗口已关闭，未完成登录"}),
                );
                return;
            }
            let all: Vec<tauri::webview::Cookie<'static>> = win.cookies().unwrap_or_default();
            let (wap, pc) = cookies_by_domain(&all);
            // 诊断日志：每 5 秒输出一次两域 cookie 名单
            if tick % 5 == 0 {
                let mut names_w: Vec<&String> = wap.keys().collect();
                let mut names_p: Vec<&String> = pc.keys().collect();
                names_w.sort();
                names_p.sort();
                eprintln!("[login] t={tick} wap={names_w:?} pc={names_p:?}");
            }
            // 第 1 步：wap 域出现 SUB → 立即校验；有效才进入第 2 步（快通道：webview 已登录则秒过）
            if wap_cookie.is_empty() {
                if wap.get("SUB").is_some_and(|v| !v.is_empty()) {
                    let candidate = map_cookie_string(&wap);
                    match mapi::login_st(&st, &candidate).await {
                        Ok((_, u)) => {
                            wap_cookie = candidate;
                            wap_uid = u;
                            eprintln!("[login] wap SUB valid, navigating to weibo.com …");
                            let _ = win.set_title("第 1 步完成 ✓ 正在同步网页版会话（若页面未自动登录，请手动登录网页版）");
                            let _ = win.eval("window.location.href='https://weibo.com/'");
                        }
                        Err(_) => {
                            if !reset_once {
                                reset_once = true;
                                eprintln!("[login] wap SUB invalid, clearing and reloading login page …");
                                let _ = win.clear_all_browsing_data();
                                let _ = win.eval(&format!(
                                    "window.location.href='{login_url_str}'"
                                ));
                            }
                        }
                    }
                }
            }
            // 第 2 步：pc 域出现 SUB（SSO 或手动登录网页版）→ 收工
            if !wap_cookie.is_empty() && pc_cookie.is_empty() {
                if pc.get("SUB").is_some_and(|v| !v.is_empty()) {
                    pc_cookie = map_cookie_string(&pc);
                    eprintln!("[login] pc SUB captured, saving …");
                    break;
                }
            }
        }

        // 校验 + 保存
        let mut ok = false;
        let mut err = String::new();
        let mut uid = String::new();
        if wap_cookie.is_empty() {
            err = "登录超时（10 分钟）未检测到微博会话，请重试".into();
        } else {
            // 两域 cookie 合并（pc 域的键值补进 wap 串里，同名的以 wap 为准）
            let mut merged = wap_cookie.clone();
            if !pc_cookie.is_empty() {
                merged = merge_cookies(&merged, &pc_cookie);
            } else {
                err = "手机版登录成功，但网页版会话未同步（私信/群聊/@我可能不可用）".
                    to_string();
            }
            if let Ok(mut w) = st.config.write() {
                w.cookie = merged;
            }
            if !wap_uid.is_empty() {
                // 轮询里 login_st 已校验过，直接用结果
                uid = wap_uid;
                if let Ok(mut w) = st.config.write() {
                    w.uid = uid.clone();
                }
                ok = true;
                if !pc_cookie.is_empty() {
                    err.clear();
                }
            } else {
                // 理论走不到：兜底再校验一次
                match mapi::login_st(&st, &wap_cookie).await {
                    Ok((_, u)) => {
                        uid = u;
                        if let Ok(mut w) = st.config.write() {
                            w.uid = uid.clone();
                        }
                        ok = true;
                        if !pc_cookie.is_empty() {
                            err.clear();
                        }
                    }
                    Err(e) => err = format!("cookie 已保存但校验失败：{e}"),
                }
            }
            let _ = st.save();
        }
        let _ = win.close();
        use tauri::Emitter;
        let _ = app2.emit(
            "login-done",
            serde_json::json!({"ok": ok, "uid": uid, "error": err}),
        );
    });

    Ok(())
}

/// 用户主页一页（profile 仅首页返回；items + since_id 翻页）
#[derive(serde::Serialize)]
struct UserPage {
    #[serde(skip_serializing_if = "Option::is_none")]
    profile: Option<mapi::UserProfile>,
    items: Vec<weibo::WeiboItem>,
    since_id: String,
}

#[tauri::command]
async fn get_user_page(
    state: tauri::State<'_, Arc<AppState>>,
    uid: String,
) -> Result<UserPage, String> {
    let (profile, mut items, since_id) = mapi::user_page(&state, &uid, "").await?;
    state.archive.record_weibo_items(&mut items);
    Ok(UserPage {
        profile,
        items,
        since_id,
    })
}

/// 用户主页微博翻页（since_id 传上一页返回值，空串表示没有更多）
#[tauri::command]
async fn get_user_timeline(
    state: tauri::State<'_, Arc<AppState>>,
    uid: String,
    since_id: String,
) -> Result<UserPage, String> {
    let (_, mut items, next) = mapi::user_page(&state, &uid, &since_id).await?;
    state.archive.record_weibo_items(&mut items);
    Ok(UserPage {
        profile: None,
        items,
        since_id: next,
    })
}

/// 昵称 → uid（点 @提及 / 评论者昵称进主页用）
#[tauri::command]
async fn resolve_user(
    state: tauri::State<'_, Arc<AppState>>,
    name: String,
) -> Result<String, String> {
    mapi::resolve_user_by_name(state.inner(), &name).await
}

/// 用系统默认浏览器打开外部链接（只允许 http/https）
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("仅支持打开 http/https 链接".into());
    }
    std::process::Command::new("open")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开链接失败：{e}"))
}

/// 时间线分页（瀑布流）：传页码，第一页不传
#[tauri::command]
async fn get_timeline(
    state: tauri::State<'_, Arc<AppState>>,
    page: Option<u32>,
) -> Result<weibo::TimelinePage, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    let (mut items, next) = mapi::home_timeline(state.inner(), page.unwrap_or(1)).await?;
    state.archive.record_weibo_items(&mut items);
    Ok(weibo::TimelinePage {
        items,
        next_page: next,
    })
}

#[tauri::command]
async fn get_mentions(
    state: tauri::State<'_, Arc<AppState>>,
    _count: Option<u32>,
) -> Result<Vec<weibo::WeiboItem>, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    let mut items = weibo::mentions_web(state.inner(), cfg.web_cookie(), 1).await?;
    state.archive.record_weibo_items(&mut items);
    Ok(items)
}

#[tauri::command]
async fn post_status(state: tauri::State<'_, Arc<AppState>>, text: String) -> Result<(), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    mapi::update_status(state.inner(), &text)
        .await
        .map(|_| ())
}

#[tauri::command]
async fn get_chats(state: tauri::State<'_, Arc<AppState>>) -> Result<Vec<webdm::ChatItem>, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    let uid = mapi::my_uid(state.inner()).await?;
    webdm::chat_list(state.inner(), cfg.web_cookie(), &uid, 1).await
}

#[tauri::command]
async fn get_chat_messages(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
    cursor: Option<String>,
) -> Result<webdm::ChatPage, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    let uid = mapi::my_uid(state.inner()).await?;
    webdm::chat_messages(
        state.inner(),
        cfg.web_cookie(),
        &uid,
        &chat_id,
        cursor.as_deref(),
    )
    .await
}

/// 上报会话已读（清服务端未读角标；失败静默，前端本地同时清零）
#[tauri::command]
async fn mark_chat_read(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
) -> Result<(), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Ok(());
    }
    webdm::mark_chat_read(state.inner(), cfg.web_cookie(), &chat_id).await
}

#[tauri::command]
async fn send_chat_message(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
    text: String,
) -> Result<(), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    webdm::send_message(state.inner(), cfg.web_cookie(), &chat_id, &text)
        .await
        .map(|_| ())
}

// ---------- 搜索与互动 ----------

#[tauri::command]
async fn search_weibo(
    state: tauri::State<'_, Arc<AppState>>,
    keyword: String,
    page: Option<u32>,
) -> Result<Vec<weibo::WeiboItem>, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    let mut items = mapi::search(state.inner(), keyword.trim(), page.unwrap_or(1)).await?;
    state.archive.record_weibo_items(&mut items);
    Ok(items)
}

/// 微博热搜榜（免登录也可用，有 cookie 更稳）
#[tauri::command]
async fn get_hot_search(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<weibo::HotSearchItem>, String> {
    let cfg = state.cfg();
    weibo::hot_search(state.inner(), cfg.web_cookie()).await
}

/// 微博发现 / 推荐信息流（支持频道切换与分页）
#[tauri::command]
async fn get_discover_feed(
    state: tauri::State<'_, Arc<AppState>>,
    category: Option<String>,
    page: Option<u32>,
) -> Result<Vec<weibo::WeiboItem>, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    let mut items = mapi::discover_feed(
        state.inner(),
        category.as_deref().unwrap_or("hot"),
        page.unwrap_or(1),
    )
    .await?;
    state.archive.record_weibo_items(&mut items);
    Ok(items)
}

#[tauri::command]
async fn like_weibo(state: tauri::State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    mapi::like(state.inner(), &id).await
}

#[tauri::command]
async fn comment_weibo(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    text: String,
) -> Result<(), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    if text.trim().is_empty() {
        return Err("评论内容不能为空".into());
    }
    mapi::comment(state.inner(), &id, text.trim()).await
}

#[tauri::command]
async fn get_comments(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<Vec<mapi::CommentItem>, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    mapi::comments_hotflow(state.inner(), &id).await
}

#[tauri::command]
async fn set_follow(
    state: tauri::State<'_, Arc<AppState>>,
    uid: String,
    follow: bool,
) -> Result<(), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    mapi::set_follow(state.inner(), &uid, follow).await
}

/// 关注列表检查：拉取某用户可见关注列表的一页（前端引擎逐页排队检查）
#[tauri::command]
async fn get_following_page(
    state: tauri::State<'_, Arc<AppState>>,
    uid: String,
    page: u32,
) -> Result<weibo::FollowingPage, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    weibo::following_page(state.inner(), &cfg.web_cookie(), &uid, page).await
}

/// 拉取微博官方屏蔽名单的一页（本地屏蔽降噪：一键导入用）
#[tauri::command]
async fn get_filtered_users(
    state: tauri::State<'_, Arc<AppState>>,
    page: u32,
) -> Result<(Vec<weibo::FilteredUser>, bool), String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    weibo::filtered_users(state.inner(), &cfg.web_cookie(), page).await
}

/// 展开长文全文（「…全文」截断的微博用）
#[tauri::command]
async fn get_full_text(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<String, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    weibo::long_text(state.inner(), &cfg.cookie, &id).await
}

/// 展开转发原微博的长文全文（优先用 retweeted_id 直查；若旧快照缺 id 则通过 parent_id 反查）
#[tauri::command]
async fn get_retweeted_full_text(
    state: tauri::State<'_, Arc<AppState>>,
    parent_id: String,
    retweeted_id: Option<String>,
) -> Result<String, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    weibo::retweeted_long_text(state.inner(), &cfg.cookie, &parent_id, retweeted_id.as_deref()).await
}

/// 解析短链接 / 微博链接类型（用于应用内沉浸查看）
#[tauri::command]
async fn resolve_link(
    state: tauri::State<'_, Arc<AppState>>,
    url: String,
) -> Result<weibo::ResolvedLink, String> {
    weibo::resolve_link(state.inner(), &url).await
}

/// 获取单条微博详情（支持数字 mid 或 base62 mblogid/bid；若已删/无权限则自动回退本地防秒删快照）
#[tauri::command]
async fn get_weibo_detail(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Result<weibo::WeiboItem, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未登录微博，请先到设置页一键登录".into());
    }
    match weibo::status_detail(state.inner(), &cfg.cookie, &id).await {
        Ok(mut item) => {
            let mut one = vec![item];
            state.archive.record_weibo_items(&mut one);
            item = one.remove(0);
            Ok(item)
        }
        Err(err) => {
            if let Some(snap) = state.archive.get_weibo_snapshot(&id) {
                Ok(snap)
            } else {
                Err(err)
            }
        }
    }
}

// ---------- 本地归档 / 防撤回 / 多维搜索 / 群主关注 Commands ----------

#[tauri::command]
fn search_chat_archive(
    state: tauri::State<'_, Arc<AppState>>,
    req: archive::ChatSearchRequest,
) -> Vec<webdm::ChatMessage> {
    state.archive.search_chat_messages(&req)
}

#[tauri::command]
fn get_chat_context_around(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
    target_msg_id: String,
    before: Option<usize>,
    after: Option<usize>,
) -> Vec<webdm::ChatMessage> {
    state.archive.get_chat_context_around(
        &chat_id,
        &target_msg_id,
        before.unwrap_or(15),
        after.unwrap_or(20),
    )
}

#[tauri::command]
fn find_quoted_message(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
    before_msg_id: String,
    author: String,
    snippet: String,
) -> Option<String> {
    state
        .archive
        .find_quoted_message(&chat_id, &before_msg_id, &author, &snippet)
}

#[tauri::command]
fn toggle_watched_member(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
    uid: String,
) -> Vec<String> {
    state.archive.toggle_watched_member(&chat_id, &uid)
}

#[tauri::command]
fn get_watched_members(
    state: tauri::State<'_, Arc<AppState>>,
    chat_id: String,
) -> Vec<String> {
    state.archive.get_watched_members(&chat_id)
}

#[tauri::command]
fn get_archive_stats(state: tauri::State<'_, Arc<AppState>>) -> archive::ArchiveStats {
    state.archive.stats()
}

/// 立即校验当前 Cookie 是否有效（设置页保存后即时反馈用）
/// 返回 {ok, uid, error, keys}：ok=是否登录有效；keys=cookie 里带了哪些键
#[tauri::command]
async fn check_cookie(state: tauri::State<'_, Arc<AppState>>) -> Result<serde_json::Value, String> {
    let cfg = state.cfg();
    let keys: Vec<String> = cfg
        .cookie
        .split(';')
        .filter_map(|p| p.trim().split_once('='))
        .map(|(k, _)| k.trim().to_string())
        .collect();
    let has_sub = keys.iter().any(|k| k == "SUB");
    if cfg.cookie.trim().is_empty() {
        return Ok(serde_json::json!({"ok": false, "uid": "", "error": "还没有 Cookie，请先登录或粘贴", "keys": keys, "has_sub": false}));
    }
    if !has_sub {
        return Ok(serde_json::json!({"ok": false, "uid": "", "error": "Cookie 里没有 SUB（登录凭证）。注意 SUB 是 httpOnly 的，浏览器 document.cookie 复制不到，请从网络请求的 Cookie 请求头里复制完整 Cookie", "keys": keys, "has_sub": false}));
    }
    match mapi::login_st(state.inner(), &cfg.cookie).await {
        Ok((_, uid)) => Ok(serde_json::json!({"ok": true, "uid": uid, "error": "", "keys": keys, "has_sub": true})),
        Err(e) => Ok(serde_json::json!({"ok": false, "uid": "", "error": e, "keys": keys, "has_sub": true})),
    }
}

/// 同步 macOS 原生窗口外观（解决系统深色+应用浅色时 sidebar NSVisualEffectView 发暗割裂的问题）
#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let target = match theme.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    window.set_theme(target).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
struct UserBrief {
    uid: String,
    screen_name: String,
    avatar: String,
    description: String,
}

async fn fetch_user_brief(cookie: &str, uid: &str) -> Result<UserBrief, String> {
    static BRIEF_CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, UserBrief>>> =
        std::sync::OnceLock::new();
    let cache = BRIEF_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(uid) {
            return Ok(hit.clone());
        }
    }
    let url = format!("https://weibo.com/ajax/profile/info?uid={uid}");
    let resp = shared_img_client()
        .get(&url)
        .header("Cookie", cookie)
        .header("Referer", "https://weibo.com/")
        .header("X-Requested-With", "XMLHttpRequest")
        .send()
        .await
        .map_err(|e| format!("拉取用户资料失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("用户资料接口 HTTP {}", resp.status()));
    }
    let v: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析用户资料失败：{e}"))?;
    let u = v
        .pointer("/data/user")
        .ok_or_else(|| "用户资料缺少 data.user".to_string())?;
    let screen_name = u
        .get("screen_name")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let avatar = u
        .get("avatar_hd")
        .and_then(|s| s.as_str())
        .or_else(|| u.get("avatar_large").and_then(|s| s.as_str()))
        .or_else(|| u.get("profile_image_url").and_then(|s| s.as_str()))
        .unwrap_or("")
        .to_string();
    let description = u
        .get("description")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    let brief = UserBrief {
        uid: uid.to_string(),
        screen_name,
        avatar,
        description,
    };
    if let Ok(mut guard) = cache.lock() {
        guard.insert(uid.to_string(), brief.clone());
    }
    Ok(brief)
}

/// 获取当前已登录微博用户的头像与昵称（左下角 User 卡片展示）
#[tauri::command]
async fn get_current_user(state: tauri::State<'_, Arc<AppState>>) -> Result<Option<UserBrief>, String> {
    let cfg = state.cfg();
    if cfg.cookie.trim().is_empty() {
        return Ok(None);
    }
    let mut uid = cfg.uid.trim().to_string();
    if uid.is_empty() {
        if let Ok((_, resolved_uid)) = mapi::login_st(state.inner(), &cfg.cookie).await {
            uid = resolved_uid;
        }
    }
    if uid.is_empty() {
        return Ok(None);
    }
    match fetch_user_brief(&cfg.cookie, &uid).await {
        Ok(b) => Ok(Some(b)),
        Err(_) => Ok(Some(UserBrief {
            uid: uid.clone(),
            screen_name: format!("UID {uid}"),
            avatar: String::new(),
            description: String::new(),
        })),
    }
}

/// 批量按需补全群主/管理员的头像与昵称（最多 8 人，带内存缓存）
#[tauri::command]
async fn get_users_brief(
    state: tauri::State<'_, Arc<AppState>>,
    uids: Vec<String>,
) -> Result<Vec<UserBrief>, String> {
    let cfg = state.cfg();
    if cfg.cookie.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for uid in uids.into_iter().filter(|u| !u.trim().is_empty()).take(8) {
        if let Ok(b) = fetch_user_brief(&cfg.cookie, uid.trim()).await {
            out.push(b);
        }
    }
    Ok(out)
}

/// Agent 服务的当前状态（前端设置页展示用）
#[tauri::command]
fn agent_status(state: tauri::State<Arc<AppState>>) -> serde_json::Value {
    let cfg = state.cfg();
    serde_json::json!({
        "enabled": cfg.agent_enabled,
        "port": cfg.agent_port,
        "secured": !cfg.agent_token.trim().is_empty(),
        "health": format!("http://127.0.0.1:{}/health", cfg.agent_port),
        "rpc": format!("http://127.0.0.1:{}/rpc", cfg.agent_port),
    })
}

// ---------- 即刻集成 Commands ----------

#[tauri::command]
async fn jike_get_account() -> Result<Option<jike::JikeAccount>, String> {
    let mgr = jike::get_jike_manager();
    Ok(mgr.load_account().await)
}

/// 网页版登录页的注入脚本：扫码成功后 web.okjike.com 会把 token 写进 localStorage，
/// 轮询读到后跳转到一个保留域名，由 `on_navigation` 截获（导航被取消，不会真的发出请求）。
const JIKE_LOGIN_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

const JIKE_LOGIN_SCRIPT: &str = r##"
(function () {
  // 即刻网页会拦截它识别不了的浏览器：伪装成 Chrome
  try {
    var ua = "__UA__";
    Object.defineProperty(navigator, "userAgent", { get: function () { return ua; } });
    Object.defineProperty(navigator, "appVersion", { get: function () { return ua.slice(8); } });
    Object.defineProperty(navigator, "vendor", { get: function () { return "Google Inc."; } });
    if (!window.chrome) window.chrome = { runtime: {} };
  } catch (e) {}
  if (location.hostname !== "web.okjike.com") return;
  if (window.__wlJikeWatch) return;
  window.__wlJikeWatch = true;
  var KEYS = ["JK_ACCESS_TOKEN", "JK_REFRESH_TOKEN"];
  // 每次打开登录窗口都从二维码开始：清掉上次残留的网页会话（可能已过期，也便于换号）
  try {
    if (!sessionStorage.getItem("__wlFresh")) {
      sessionStorage.setItem("__wlFresh", "1");
      KEYS.forEach(function (k) { localStorage.removeItem(k); });
    }
  } catch (e) {}
  var sent = false;
  function check() {
    if (sent) return;
    try {
      var at = localStorage.getItem(KEYS[0]);
      var rt = localStorage.getItem(KEYS[1]);
      if (!at || !rt) return;
      sent = true;
      var did = localStorage.getItem("JK_DEVICE_ID") || "";
      // 凭据交给 App 后不在网页存储里留副本
      KEYS.forEach(function (k) { localStorage.removeItem(k); });
      try {
        var mask = document.createElement("div");
        var dark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
        mask.textContent = "✓ 登录成功，正在保存…";
        mask.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;font:500 15px -apple-system,sans-serif;background:" + (dark ? "#1c1c1e" : "#fff") + ";color:" + (dark ? "#f2f2f7" : "#1c1c1e") + ";";
        document.documentElement.appendChild(mask);
      } catch (e) {}
      var q = "at=" + encodeURIComponent(at) + "&rt=" + encodeURIComponent(rt) + "&did=" + encodeURIComponent(did);
      window.location.href = "https://jike-login.weibolite.invalid/?" + q;
    } catch (e) {}
  }
  // 写入 token 的瞬间就截获，轮询只作兜底
  try {
    var rawSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function () {
      var r = rawSet.apply(this, arguments);
      setTimeout(check, 0);
      return r;
    };
  } catch (e) {}
  setInterval(check, 400);
})();
"##;

/// 打开即刻网页版登录窗口（用即刻 App 扫码），登录成功后保存凭据并关闭窗口，
/// 通过 `jike-login-done` 事件通知前端。网页里已有有效会话时会直接完成。
#[tauri::command]
async fn open_jike_login_window(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::{Emitter, WebviewUrl};

    if let Some(w) = app.get_webview_window("jike-login") {
        let _ = w.set_focus();
        return Ok(());
    }
    let url: tauri::Url = "https://web.okjike.com/login"
        .parse()
        .map_err(|e| format!("解析即刻登录地址失败：{e}"))?;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(String, String, String)>();
    let win = tauri::WebviewWindowBuilder::new(&app, "jike-login", WebviewUrl::External(url))
        .title("登录即刻 · 用即刻 App 扫码")
        .inner_size(800.0, 680.0)
        .center()
        .min_inner_size(640.0, 560.0)
        // 即刻网页只放行它认识的新版浏览器，WKWebView 会被判为“Safari v”
        .user_agent(JIKE_LOGIN_UA)
        .initialization_script(JIKE_LOGIN_SCRIPT.replace("__UA__", JIKE_LOGIN_UA))
        .on_navigation(move |url| {
            if url.host_str() != Some("jike-login.weibolite.invalid") {
                return true;
            }
            let get = |k: &str| {
                url.query_pairs()
                    .find(|(name, _)| name == k)
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default()
            };
            let _ = tx.send((get("at"), get("rt"), get("did")));
            false
        })
        .build()
        .map_err(|e| format!("打开即刻登录窗口失败：{e}"))?;

    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let mgr = jike::get_jike_manager();
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(600);
        let mut result: Result<jike::JikeAccount, String> =
            Err("登录超时（10 分钟）未检测到即刻会话，请重试".into());
        loop {
            let msg = tokio::select! {
                m = rx.recv() => m,
                _ = tokio::time::sleep_until(deadline) => break,
            };
            // 通道关闭 = 窗口被用户关掉（导航回调随 webview 一起释放）
            let Some((at, rt, did)) = msg else {
                if result.is_err() {
                    result = Err("登录窗口已关闭，未完成即刻登录".into());
                }
                break;
            };
            match mgr.login_with_tokens(at, rt, Some(did)).await {
                Ok(acc) => {
                    result = Ok(acc);
                    break;
                }
                Err(e) => {
                    // 网页里残留的是失效会话：清掉后重新加载登录页，继续等扫码
                    eprintln!("[jike-login] stale tokens: {e}");
                    result = Err(e);
                    let _ = win.eval(
                        "localStorage.removeItem('JK_ACCESS_TOKEN');localStorage.removeItem('JK_REFRESH_TOKEN');window.location.replace('https://web.okjike.com/login');",
                    );
                }
            }
        }
        let _ = win.close();
        let payload = match result {
            Ok(acc) => serde_json::json!({"ok": true, "screen_name": acc.screen_name, "user_id": acc.user_id}),
            Err(e) => serde_json::json!({"ok": false, "error": e}),
        };
        let _ = app2.emit("jike-login-done", payload);
    });

    Ok(())
}

#[tauri::command]
async fn jike_logout(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Emitter;
    jike::get_jike_manager().logout().await?;
    let _ = app.emit("jike-account-changed", ());
    Ok(())
}

#[tauri::command]
fn jike_get_snapshot(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
) -> Option<jike::JikePostItem> {
    state.archive.get_jike_snapshot(&id)
}

#[tauri::command]
async fn jike_get_following_feed(
    state: tauri::State<'_, Arc<AppState>>,
    load_more_key: Option<String>,
) -> Result<jike::JikeFeedPage, String> {
    let mut page = jike::get_following_feed(load_more_key).await?;
    state.archive.record_jike_items(&mut page.items);
    Ok(page)
}

#[tauri::command]
async fn jike_get_recommend_feed(
    state: tauri::State<'_, Arc<AppState>>,
    load_more_key: Option<String>,
) -> Result<jike::JikeFeedPage, String> {
    let mut page = jike::get_recommend_feed(load_more_key).await?;
    state.archive.record_jike_items(&mut page.items);
    Ok(page)
}

#[tauri::command]
async fn jike_get_notifications(load_more_key: Option<String>) -> Result<Vec<jike::JikeNotificationItem>, String> {
    jike::get_notifications(load_more_key).await
}

#[tauri::command]
async fn jike_create_post(content: String, topic_id: Option<String>) -> Result<serde_json::Value, String> {
    jike::create_post(content, topic_id).await
}

#[tauri::command]
async fn jike_like_post(post_id: String, post_type: String) -> Result<serde_json::Value, String> {
    jike::like_post(post_id, post_type).await
}

#[tauri::command]
async fn jike_unlike_post(post_id: String, post_type: String) -> Result<serde_json::Value, String> {
    jike::unlike_post(post_id, post_type).await
}

#[tauri::command]
async fn jike_get_comments(
    target_id: String,
    target_type: Option<String>,
    load_more_key: Option<String>,
) -> Result<jike::JikeCommentsPage, String> {
    jike::get_comments(target_id, target_type, load_more_key).await
}

#[tauri::command]
async fn jike_add_comment(
    target_id: String,
    target_type: Option<String>,
    content: String,
    reply_to_comment_id: Option<String>,
) -> Result<serde_json::Value, String> {
    jike::add_comment(target_id, target_type, content, reply_to_comment_id).await
}

#[tauri::command]
async fn jike_like_comment(
    comment_id: String,
    target_type: Option<String>,
) -> Result<serde_json::Value, String> {
    jike::like_comment(comment_id, target_type).await
}

#[tauri::command]
async fn jike_unlike_comment(
    comment_id: String,
    target_type: Option<String>,
) -> Result<serde_json::Value, String> {
    jike::unlike_comment(comment_id, target_type).await
}

#[tauri::command]
async fn jike_get_video_url(
    post_id: String,
    post_type: Option<String>,
) -> Result<Option<String>, String> {
    let mgr = jike::get_jike_manager();
    let p_type = post_type.as_deref().unwrap_or("ORIGINAL_POST");
    Ok(mgr.get_video_url(&post_id, p_type).await)
}

#[tauri::command]
async fn jike_topic_search(
    keywords: String,
    load_more_key: Option<String>,
) -> Result<jike::JikeTopicSearchPage, String> {
    jike::jike_topic_search(keywords, load_more_key).await
}

#[tauri::command]
async fn jike_topic_feed(
    topic_id: String,
    tab: Option<String>,
    load_more_key: Option<String>,
) -> Result<jike::JikeTopicPage, String> {
    jike::jike_topic_feed(topic_id, tab, load_more_key).await
}

#[tauri::command]
async fn jike_get_post_detail(
    state: tauri::State<'_, Arc<AppState>>,
    id: String,
    post_type: Option<String>,
) -> Result<jike::JikePostItem, String> {
    match jike::get_post_detail(&id, post_type.as_deref()).await {
        Ok(item) => {
            let mut one = vec![item];
            state.archive.record_jike_items(&mut one);
            Ok(one.remove(0))
        }
        Err(err) => {
            // 原动态已删除时回退本地归档快照（防秒删留底）
            if let Some(snap) = state.archive.get_jike_snapshot(&id) {
                Ok(snap)
            } else {
                Err(err)
            }
        }
    }
}

#[tauri::command]
async fn jike_list_subscribed_topics(
    load_more_key: Option<String>,
) -> Result<jike::JikeTopicSearchPage, String> {
    jike::jike_list_subscribed_topics(load_more_key).await
}

#[tauri::command]
async fn jike_list_shortcut_topics() -> Result<Vec<jike::JikeTopic>, String> {
    jike::jike_list_shortcut_topics().await
}

#[tauri::command]
async fn jike_get_topic_detail(topic_id: String) -> Result<jike::JikeTopic, String> {
    jike::jike_get_topic_detail(topic_id).await
}

#[tauri::command]
async fn jike_set_topic_subscription(topic_id: String, subscribed: bool) -> Result<bool, String> {
    jike::jike_set_topic_subscription(topic_id, subscribed).await
}

#[tauri::command]
async fn jike_set_topic_shortcut(topic_id: String, pinned: bool) -> Result<bool, String> {
    jike::jike_set_topic_shortcut(topic_id, pinned).await
}

// ---------- 图片代理协议 ----------
// 新浪图床对 Referer 做了 ACL（tauri://localhost 会被 403 denied by Referer ACL），
// WKWebView 对 <meta referrer> 的支持也不可靠，所以图片统一走 Rust 侧代理：
// 前端用 weiboimg://localhost/<encodeURIComponent(原始url)>，Rust 无 Referer 拉取后回传。

pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(
                std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("zz"),
                16,
            ) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 进程内有界 LRU 图片缓存（上限 64 MiB / 240 张，跳过视频与 Range 请求），
/// 避免反复打开大图或来回滚动时重复走网络，解决看图卡顿。
struct CachedImg {
    content_type: String,
    bytes: Vec<u8>,
    last_used: u64,
}

struct ImgCache {
    map: std::collections::HashMap<String, CachedImg>,
    total_bytes: usize,
    tick: u64,
}

impl ImgCache {
    const MAX_BYTES: usize = 128 * 1024 * 1024;
    const MAX_ENTRIES: usize = 600;
    const MAX_ITEM_BYTES: usize = 8 * 1024 * 1024;

    fn new() -> Self {
        Self {
            map: std::collections::HashMap::new(),
            total_bytes: 0,
            tick: 0,
        }
    }

    fn get(&mut self, key: &str) -> Option<(String, Vec<u8>)> {
        self.tick = self.tick.wrapping_add(1);
        let t = self.tick;
        let entry = self.map.get_mut(key)?;
        entry.last_used = t;
        Some((entry.content_type.clone(), entry.bytes.clone()))
    }

    fn insert(&mut self, key: String, content_type: String, bytes: Vec<u8>) {
        let len = bytes.len();
        if len == 0 || len > Self::MAX_ITEM_BYTES {
            return;
        }
        if let Some(old) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes.len());
        }
        while (self.total_bytes + len > Self::MAX_BYTES || self.map.len() >= Self::MAX_ENTRIES)
            && !self.map.is_empty()
        {
            if let Some(oldest_key) = self
                .map
                .iter()
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone())
            {
                if let Some(removed) = self.map.remove(&oldest_key) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
                }
            } else {
                break;
            }
        }
        self.tick = self.tick.wrapping_add(1);
        self.total_bytes += len;
        self.map.insert(
            key,
            CachedImg {
                content_type,
                bytes,
                last_used: self.tick,
            },
        );
    }
}

fn img_cache() -> &'static std::sync::Mutex<ImgCache> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<ImgCache>> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(ImgCache::new()))
}

fn shared_img_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15")
            .connect_timeout(std::time::Duration::from_secs(8))
            .timeout(std::time::Duration::from_secs(20))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(24)
            .build()
            .expect("img client")
    })
}

/// 若传入的是 weiboimg://localhost/<encoded> 代理地址，自动还原为原始 HTTP(S) URL
fn normalize_image_url(input: &str) -> String {
    let trimmed = input.trim();
    if let Some(rest) = trimmed.strip_prefix("weiboimg://localhost/") {
        if let Some((path, q)) = rest.split_once('?') {
            let mut decoded = percent_decode(path);
            if !decoded.contains('?') {
                decoded.push('?');
                decoded.push_str(q);
            }
            return decoded;
        }
        return percent_decode(rest);
    }
    trimmed.to_string()
}

/// 复用 LRU 内存缓存与反盗链头（含私信加密图 Cookie）拉取图片原始字节
async fn fetch_image_bytes(raw: &str, cookie: Option<&str>) -> Result<(String, Vec<u8>), String> {
    if !raw.starts_with("http://") && !raw.starts_with("https://") {
        return Err(format!("无效图片链接：{raw}"));
    }

    if let Ok(mut guard) = img_cache().lock() {
        if let Some(hit) = guard.get(raw) {
            if !hit.1.is_empty() {
                return Ok(hit);
            }
        }
    }

    let client = shared_img_client();
    let mut req = client.get(raw);
    if raw.contains("upload.api.weibo.com") {
        req = req.header("Referer", "https://api.weibo.com/chat/");
        if let Some(c) = cookie {
            if !c.is_empty() {
                req = req.header("Cookie", c);
            }
        }
    } else if raw.contains("sinaimg.cn")
        || raw.contains("sinajs.cn")
        || raw.contains("weibocdn.com")
        || raw.contains("video.weibo.com")
    {
        req = req.header("Referer", "https://m.weibo.cn/");
    }

    let resp = req.send().await.map_err(|e| format!("拉取图片失败：{e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("图片请求返回 HTTP {}", status.as_u16()));
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取图片内容失败：{e}"))?
        .to_vec();
    if bytes.is_empty() {
        return Err("图片内容为空".into());
    }
    if ct.starts_with("text/") || ct.contains("json") || ct.contains("html") {
        return Err(format!("返回内容不是图片（{ct}），请检查微博登录态"));
    }

    if !ct.starts_with("video/") {
        if let Ok(mut guard) = img_cache().lock() {
            guard.insert(raw.to_string(), ct.clone(), bytes.clone());
        }
    }
    Ok((ct, bytes))
}

#[cfg(target_os = "macos")]
fn write_image_bytes_to_clipboard(bytes: &[u8]) -> Result<(), String> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!(
        "weibo_mac_clip_{}_{}.img",
        std::process::id(),
        nanos
    ));
    std::fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时图片失败：{e}"))?;

    // 通过 macOS 原生 AppKit NSPasteboard 同时写入 PNG 与 TIFF，
    // 自动兼容 PNG/JPEG/WebP/GIF/HEIC，可直接 ⌘V 粘贴到微信、浏览器、备忘录等任意应用。
    const JXA_COPY_IMAGE: &str = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
function run(argv) {
  var path = argv[0];
  var data = $.NSData.dataWithContentsOfFile(path);
  if (!data || data.isNil()) { throw new Error("读取图片文件失败"); }
  var isPng = false;
  if (data.length >= 8) {
    var sig = ObjC.deepUnwrap(
      $.NSString.alloc.initWithDataEncoding(
        data.subdataWithRange($.NSMakeRange(1, 3)),
        $.NSASCIIStringEncoding
      )
    );
    if (sig === "PNG") isPng = true;
  }
  var img = $.NSImage.alloc.initWithData(data);
  if (!img || img.isNil()) { throw new Error("无法解码图片格式"); }
  var tiff = img.TIFFRepresentation;
  var pngData = isPng ? data : null;
  if (!pngData && tiff && !tiff.isNil()) {
    var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    if (rep && !rep.isNil()) {
      pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
    }
  }
  var pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  var ok = false;
  if (pngData && !pngData.isNil()) {
    pb.setDataForType(pngData, $.NSPasteboardTypePNG);
    ok = true;
  }
  if (tiff && !tiff.isNil()) {
    pb.setDataForType(tiff, $.NSPasteboardTypeTIFF);
    ok = true;
  }
  if (!ok) { throw new Error("写入剪贴板失败"); }
  return "OK";
}
"#;

    let output = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", JXA_COPY_IMAGE, "--"])
        .arg(&tmp_path)
        .output();
    let _ = std::fs::remove_file(&tmp_path);

    let out = output.map_err(|e| format!("调用剪贴板服务失败：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "写入系统剪贴板失败".into()
        } else {
            format!("写入系统剪贴板失败：{err}")
        });
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn write_image_bytes_to_clipboard(_bytes: &[u8]) -> Result<(), String> {
    Err("当前平台暂不支持原生图片剪贴板".into())
}

/// 下载私信/群聊附件到 ~/Downloads（带登录 Cookie，返回保存路径）
#[tauri::command]
async fn download_chat_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    url: String,
    suggested_name: Option<String>,
    choose_path: Option<bool>,
) -> Result<String, String> {
    use std::path::PathBuf;
    use tauri_plugin_dialog::DialogExt;
    let raw = normalize_image_url(&url);
    let cookie = state.cfg().cookie;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("创建下载客户端失败：{e}"))?;
    let mut req = client.get(&raw).header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15");
    if !cookie.is_empty() {
        req = req.header("Cookie", &cookie);
    }
    if raw.contains("upload.api.weibo.com") {
        req = req.header("Referer", "https://api.weibo.com/chat/");
    }
    let resp = req.send().await.map_err(|e| format!("下载失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败：HTTP {}", resp.status()));
    }
    // 文件名：优先传入的建议名，否则从 Content-Disposition 解析，最后用 fid 兜底
    let mut name = suggested_name.filter(|n| !n.is_empty()).unwrap_or_default();
    if name.is_empty() {
        if let Some(cd) = resp.headers().get(reqwest::header::CONTENT_DISPOSITION).and_then(|v| v.to_str().ok()) {
            if let Some(start) = cd.find("filename=\"") {
                let rest = &cd[start + 10..];
                if let Some(end) = rest.find('"') {
                    name = rest[..end].to_string();
                }
            } else if let Some(start) = cd.find("filename=") {
                name = cd[start + 9..].split(';').next().unwrap_or("").trim().trim_matches('"').to_string();
            }
        }
    }
    if name.is_empty() {
        let fid = raw.rsplit("fid=").next().unwrap_or("attachment");
        name = format!("weibo_attachment_{fid}");
    }
    // 清理非法字符
    name = name.chars().map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let bytes = resp.bytes().await.map_err(|e| format!("读取下载内容失败：{e}"))?;
    let mut path: std::path::PathBuf;
    if choose_path.unwrap_or(false) {
        // Tauri 原生保存对话框（App 主线程弹出，可靠显示）
        let (tx, rx) = tokio::sync::oneshot::channel::<Option<PathBuf>>();
        app.dialog()
            .file()
            .set_file_name(&name)
            .set_title("选择保存位置")
            .save_file(move |p| {
                let _ = tx.send(p.and_then(|fp| fp.into_path().ok()));
            });
        match rx.await.unwrap_or(None) {
            Some(v) => path = v,
            None => return Ok(String::new()), // 用户取消
        }
    } else {
        let dir = dirs::download_dir().ok_or_else(|| "无法定位系统下载目录".to_string())?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建下载目录失败：{e}"))?;
        path = dir.join(&name);
        let mut i = 1;
        while path.exists() {
            let stem = std::path::Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or("weibo_attachment");
            let ext = std::path::Path::new(&name).extension().and_then(|e| e.to_str()).unwrap_or("");
            let new_name = if ext.is_empty() { format!("{stem} ({i})") } else { format!("{stem} ({i}).{ext}") };
            path = dir.join(new_name);
            i += 1;
        }
    }
    std::fs::write(&path, &bytes).map_err(|e| format!("保存文件失败：{e}"))?;
    let _ = std::process::Command::new("open").arg("-R").arg(&path).spawn();
    Ok(path.to_string_lossy().to_string())
}

/// 下载（或命中内存缓存）并将图片直接写入 macOS 系统剪贴板（支持 PNG/JPEG/WebP/GIF 与私信加密图）
#[tauri::command]
async fn copy_image_to_clipboard(
    state: tauri::State<'_, Arc<AppState>>,
    url: String,
    fallback_url: Option<String>,
) -> Result<(), String> {
    let raw = normalize_image_url(&url);
    let cookie = state.cfg().cookie;
    let cookie_opt = if cookie.is_empty() {
        None
    } else {
        Some(cookie.as_str())
    };

    let bytes = match fetch_image_bytes(&raw, cookie_opt).await {
        Ok((_, b)) => b,
        Err(first_err) => {
            if let Some(fb) = fallback_url.as_deref().map(normalize_image_url) {
                if !fb.is_empty() && fb != raw {
                    fetch_image_bytes(&fb, cookie_opt)
                        .await
                        .map(|(_, b)| b)
                        .map_err(|_| first_err)?
                } else {
                    return Err(first_err);
                }
            } else {
                return Err(first_err);
            }
        }
    };

    tokio::task::spawn_blocking(move || write_image_bytes_to_clipboard(&bytes))
        .await
        .map_err(|e| format!("剪贴板任务异常：{e}"))?
}

// ---------- 入口 ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("weiboimg", |_ctx, request, responder| {
            let client = shared_img_client();
            let mut raw = percent_decode(request.uri().path().trim_start_matches('/'));
            if let Some(q) = request.uri().query() {
                if !raw.contains('?') {
                    raw.push('?');
                    raw.push_str(q);
                }
            }
            let range_header = request
                .headers()
                .get("range")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let client = client.clone();
            tauri::async_runtime::spawn(async move {
                if !raw.starts_with("http") {
                    let resp = tauri::http::Response::builder()
                        .status(400)
                        .body(Vec::new())
                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                    responder.respond(resp);
                    return;
                }

                // 命中内存缓存直接 0ms 返回（跳过 Range 分段请求）
                if range_header.is_none() {
                    if let Ok(mut guard) = img_cache().lock() {
                        if let Some((ct, bytes)) = guard.get(&raw) {
                            let resp = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", ct)
                                .header("Content-Length", bytes.len().to_string())
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "public, max-age=604800, immutable")
                                .body(bytes)
                                .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                            responder.respond(resp);
                            return;
                        }
                    }
                }

                let mut req_builder = client.get(&raw);
                if raw.contains("upload.api.weibo.com") {
                    req_builder = req_builder.header("Referer", "https://api.weibo.com/chat/");
                    if let Some(st) = crate::state::GLOBAL_STATE.get() {
                        let c = st.cfg().cookie;
                        if !c.is_empty() {
                            req_builder = req_builder.header("Cookie", c);
                        }
                    }
                } else if raw.contains("video.weibocdn.com") || raw.contains("video.weibo.com") {
                    // 高清视频流需要登录态，Cookie 必须是拥有 'static 生命周期的字符串
                    // （cfg() 返回 clone 后的 Config，正好可安全移入 spawn 的任务）
                    req_builder = req_builder.header("Referer", "https://m.weibo.cn/");
                    if let Some(st) = crate::state::GLOBAL_STATE.get() {
                        let c = st.cfg().cookie;
                        if !c.is_empty() {
                            req_builder = req_builder.header("Cookie", c);
                        }
                    }
                } else {
                    req_builder = req_builder.header("Referer", "https://m.weibo.cn/");
                }

                let is_range = range_header.is_some();
                if let Some(range) = range_header {
                    req_builder = req_builder.header("Range", range);
                }

                match req_builder.send().await {
                    Ok(r) => {
                        // 上游 206/200 等状态原样透传，浏览器才能正确处理 Range 分段
                        let status = r.status().as_u16();
                        let ct = r
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("application/octet-stream")
                            .to_string();
                        // 必须在 r.bytes() 消费响应之前读取分段/长度信息
                        let cr = r
                            .headers()
                            .get("content-range")
                            .and_then(|v| v.to_str().ok())
                            .map(|s| s.to_string());
                        let cl = r
                            .headers()
                            .get(reqwest::header::CONTENT_LENGTH)
                            .and_then(|v| v.to_str().ok())
                            .map(|s| s.to_string());

                        // 登录失效时视频接口会回 HTML/JSON，直接塞给 <video> 只会黑屏不报错
                        let is_video_request = raw.contains("video.weibocdn.com")
                            || raw.contains("video.weibo.com")
                            || ct.starts_with("video/");
                        let ct_lower = ct.to_ascii_lowercase();
                        if is_video_request
                            && (ct_lower.starts_with("text/")
                                || ct_lower.contains("json")
                                || ct_lower.contains("html"))
                        {
                            eprintln!("[weiboimg] 视频响应类型异常 {status} {ct}: {raw}");
                            let resp = tauri::http::Response::builder()
                                .status(415)
                                .body(Vec::new())
                                .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                            responder.respond(resp);
                            return;
                        }

                        let bytes = r.bytes().await.unwrap_or_default().to_vec();

                        // 仅缓存 200 OK 的非视频图片资源
                        if status == 200 && !is_range && !ct.starts_with("video/") {
                            if let Ok(mut guard) = img_cache().lock() {
                                guard.insert(raw.clone(), ct.clone(), bytes.clone());
                            }
                        }

                        let mut b = tauri::http::Response::builder().status(status);
                        b = b
                            .header("Content-Type", ct)
                            .header("Access-Control-Allow-Origin", "*")
                            .header(
                                "Access-Control-Expose-Headers",
                                "Content-Range, Content-Length, Accept-Ranges",
                            )
                            .header("Accept-Ranges", "bytes");
                        if let Some(cr_val) = cr {
                            b = b.header("Content-Range", cr_val);
                        }
                        if let Some(cl_val) = cl {
                            b = b.header("Content-Length", cl_val);
                        }
                        if status == 200 && !is_range && !ct_lower.starts_with("video/") {
                            b = b.header("Cache-Control", "public, max-age=604800, immutable");
                        } else if status == 200 {
                            b = b.header("Cache-Control", "max-age=86400");
                        }
                        responder.respond(b.body(bytes).unwrap_or_else(|_| {
                            tauri::http::Response::new(Vec::new())
                        }));
                    }
                    Err(e) => {
                        eprintln!("[weiboimg] proxy error: {raw}: {e}");
                        let resp = tauri::http::Response::builder()
                            .status(502)
                            .body(Vec::new())
                            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                        responder.respond(resp);
                    }
                }
            });
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("cannot resolve app data dir");
            let config_path = data_dir.join("config.json");
            jike::init_app_account_path(&data_dir);
            let st = Arc::new(AppState::load(config_path));
            let _ = crate::state::GLOBAL_STATE.set(st.clone());

            if st.cfg().agent_enabled {
                let port = st.cfg().agent_port;
                let st2 = st.clone();
                tauri::async_runtime::spawn(async move {
                    agent::start(st2, port).await;
                });
            }

            // 后台轻量巡检任务：静默留底活跃会话最新消息（防撤回 + 群主未读气泡）
            {
                let st_bg = st.clone();
                let app_bg = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    use tauri::Emitter;
                    // 启动 5 秒后再做首次巡检，避免抢占首屏加载带宽
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    loop {
                        let cfg = st_bg.cfg();
                        let interval = cfg.archive_monitor_interval_secs.clamp(10, 120);
                        if cfg.archive_monitor_enabled && cfg.has_cookie() {
                            if let Ok(uid) = mapi::my_uid(&st_bg).await {
                                if let Ok(chats) =
                                    webdm::chat_list(&st_bg, cfg.web_cookie(), &uid, 1).await
                                {
                                    let changed = st_bg.archive.diff_changed_chats(&chats);
                                    let mut touched_any = false;
                                    // 单轮最多拉 4 个有变动的会话，防风控且极轻量
                                    for cid in changed.into_iter().take(4) {
                                        if let Ok(page) = webdm::chat_messages(
                                            &st_bg,
                                            cfg.web_cookie(),
                                            &uid,
                                            &cid,
                                            None,
                                        )
                                        .await
                                        {
                                            if !page.messages.is_empty() {
                                                touched_any = true;
                                            }
                                        }
                                        tokio::time::sleep(std::time::Duration::from_millis(350))
                                            .await;
                                    }
                                    if touched_any {
                                        let _ = app_bg.emit(
                                            "chat-archive-updated",
                                            serde_json::json!({ "ok": true }),
                                        );
                                    }
                                }
                            }
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(interval)).await;
                    }
                });
            }

            app.manage(st);

            // 原生 macOS 菜单栏（保留标准 Edit 剪贴板/撤销，增加视图跳转与快捷操作）
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};
                let handle = app.handle();
                let item_settings = MenuItem::with_id(handle, "open-settings", "设置…", true, Some("CmdOrCtrl+,"))?;
                let item_compose = MenuItem::with_id(handle, "compose", "发动态…", true, Some("CmdOrCtrl+N"))?;
                let item_refresh = MenuItem::with_id(handle, "refresh", "刷新当前视图", true, Some("CmdOrCtrl+R"))?;
                let item_search = MenuItem::with_id(handle, "focus-search", "搜索", true, Some("CmdOrCtrl+F"))?;
                let item_toggle_sidebar = MenuItem::with_id(handle, "toggle-sidebar", "显示/隐藏侧边栏", true, Some("Alt+CmdOrCtrl+S"))?;
                let item_tab_timeline = MenuItem::with_id(handle, "tab-timeline", "时间线", true, Some("CmdOrCtrl+1"))?;
                let item_tab_search = MenuItem::with_id(handle, "tab-search", "发现与搜索", true, Some("CmdOrCtrl+2"))?;
                let item_tab_chats = MenuItem::with_id(handle, "tab-chats", "群聊与私信", true, Some("CmdOrCtrl+3"))?;
                let item_tab_jike = MenuItem::with_id(handle, "tab-jike", "即刻", true, Some("CmdOrCtrl+4"))?;

                let app_menu = SubmenuBuilder::new(handle, "微博简")
                    .about(None)
                    .separator()
                    .item(&item_settings)
                    .separator()
                    .services()
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?;

                let file_menu = SubmenuBuilder::new(handle, "文件")
                    .item(&item_compose)
                    .item(&item_refresh)
                    .separator()
                    .close_window()
                    .build()?;

                let edit_menu = SubmenuBuilder::new(handle, "编辑")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .select_all()
                    .build()?;

                let view_menu = SubmenuBuilder::new(handle, "显示")
                    .item(&item_toggle_sidebar)
                    .separator()
                    .item(&item_tab_timeline)
                    .item(&item_tab_search)
                    .item(&item_tab_chats)
                    .item(&item_tab_jike)
                    .separator()
                    .item(&item_search)
                    .separator()
                    .fullscreen()
                    .build()?;

                let window_menu = SubmenuBuilder::new(handle, "窗口")
                    .minimize()
                    .maximize()
                    .separator()
                    .close_window()
                    .build()?;

                let menu = MenuBuilder::new(handle)
                    .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
                    .build()?;
                app.set_menu(menu)?;
            }

            Ok(())
        })
        .on_menu_event(|app, event| {
            use tauri::Emitter;
            let _ = app.emit("menu-action", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            open_login_window,
            get_timeline,
            get_mentions,
            post_status,
            get_chats,
            get_chat_messages,
            mark_chat_read,
            send_chat_message,
            search_weibo,
            get_hot_search,
            get_discover_feed,
            like_weibo,
            comment_weibo,
            get_comments,
            set_follow,
            get_following_page,
            get_filtered_users,
            get_full_text,
            get_retweeted_full_text,
            get_user_page,
            get_user_timeline,
            open_external,
            copy_image_to_clipboard,
            download_chat_file,
            set_window_theme,
            get_current_user,
            get_users_brief,
            resolve_user,
            check_cookie,
            agent_status,
            resolve_link,
            get_weibo_detail,
            search_chat_archive,
            get_chat_context_around,
            find_quoted_message,
            toggle_watched_member,
            get_watched_members,
            get_archive_stats,
            jike_get_account,
            open_jike_login_window,
            jike_logout,
            jike_get_snapshot,
            jike_get_following_feed,
            jike_get_recommend_feed,
            jike_get_notifications,
            jike_create_post,
            jike_like_post,
            jike_unlike_post,
            jike_get_comments,
            jike_add_comment,
            jike_like_comment,
            jike_unlike_comment,
            jike_get_video_url,
            jike_topic_search,
            jike_topic_feed,
            jike_get_post_detail,
            jike_list_subscribed_topics,
            jike_list_shortcut_topics,
            jike_get_topic_detail,
            jike_set_topic_subscription,
            jike_set_topic_shortcut
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
