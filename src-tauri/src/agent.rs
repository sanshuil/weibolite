//! Agent 能力层：在本机 127.0.0.1:27149 起一个 HTTP 服务，
//! 让外部 agent（CLI / MCP 客户端 / 其他模型）能安全地使用这台 App 的微博能力。
//!
//! 两套入口：
//! - REST：GET /timeline  POST /status  GET /chats  GET /chat?id=  POST /chat/send
//! - JSON-RPC（MCP 简化版）：POST /rpc，支持 initialize / tools/list / tools/call
//!
//! 安全：只绑定回环地址；若配置里设置了 agent_token，则要求 Authorization: Bearer <token>。

use crate::state::AppState;
use crate::{jike, mapi, webdm, weibo};
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

fn check_auth(state: &Arc<AppState>, headers: &HeaderMap) -> Result<(), (StatusCode, Json<Value>)> {
    let cfg = state.cfg();
    let expected = cfg.agent_token.trim().to_string();
    if expected.is_empty() {
        return Ok(());
    }
    let got = headers
        .get("Authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .strip_prefix("Bearer ")
        .unwrap_or("")
        .trim();
    if got == expected {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "invalid agent_token"})),
        ))
    }
}

// ---------- 各能力实现（REST 与 RPC 共用） ----------

async fn do_timeline(state: &Arc<AppState>, count: u32, mentions: bool) -> Result<Value, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未配置网页 cookie（去 App 设置里粘贴）".into());
    }
    let items = if mentions {
        weibo::mentions_web(state, cfg.web_cookie(), 1).await?
    } else {
        mapi::home_timeline(state, 1).await?.0
    };
    let items: Vec<_> = items.into_iter().take(count as usize).collect();
    Ok(serde_json::to_value(items).unwrap_or_default())
}

async fn do_post_status(state: &Arc<AppState>, text: &str) -> Result<Value, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未配置网页 cookie".into());
    }
    if text.trim().is_empty() {
        return Err("内容不能为空".into());
    }
    mapi::update_status(state, text).await
}

async fn do_chat_list(state: &Arc<AppState>) -> Result<Value, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未配置网页 cookie（去 App 设置里粘贴）".into());
    }
    let uid = mapi::my_uid(state).await?;
    let items = webdm::chat_list(state, cfg.web_cookie(), &uid, 1).await?;
    Ok(serde_json::to_value(items).unwrap_or_default())
}

async fn do_chat_messages(state: &Arc<AppState>, chat_id: &str, cursor: Option<&str>) -> Result<Value, String> {
    let cfg = state.cfg();
    if !cfg.has_cookie() {
        return Err("尚未配置网页 cookie".into());
    }
    let uid = mapi::my_uid(state).await?;
    let page = webdm::chat_messages(state, cfg.web_cookie(), &uid, chat_id, cursor).await?;
    Ok(serde_json::to_value(page).unwrap_or_default())
}

async fn do_jike_feed(
    st: &Arc<AppState>,
    load_more_key: Option<String>,
) -> Result<Value, String> {
    let mut page = jike::get_following_feed(load_more_key).await?;
    st.archive.record_jike_items(&mut page.items);
    Ok(serde_json::to_value(page).unwrap_or_default())
}

async fn do_jike_post(content: &str, topic_id: Option<String>) -> Result<Value, String> {
    if content.trim().is_empty() {
        return Err("动态内容不能为空".into());
    }
    jike::create_post(content.to_string(), topic_id).await
}

async fn do_jike_comments(target_id: &str, target_type: Option<String>, load_more_key: Option<String>) -> Result<Value, String> {
    let page = jike::get_comments(target_id.to_string(), target_type, load_more_key).await?;
    Ok(serde_json::to_value(page).unwrap_or_default())
}

async fn do_jike_add_comment(target_id: &str, target_type: Option<String>, content: &str, reply_to_comment_id: Option<String>) -> Result<Value, String> {
    if content.trim().is_empty() {
        return Err("评论内容不能为空".into());
    }
    jike::add_comment(target_id.to_string(), target_type, content.to_string(), reply_to_comment_id).await
}

async fn do_jike_like(id: &str, post_type: &str, unlike: bool) -> Result<Value, String> {
    if unlike {
        jike::unlike_post(id.to_string(), post_type.to_string()).await
    } else {
        jike::like_post(id.to_string(), post_type.to_string()).await
    }
}

async fn do_jike_video_url(id: &str, post_type: Option<String>) -> Result<Value, String> {
    let mgr = jike::get_jike_manager();
    let p_type = post_type.as_deref().unwrap_or("ORIGINAL_POST");
    match mgr.get_video_url(id, p_type).await {
        Some(url) => Ok(json!({ "id": id, "video_url": url })),
        None => Err("未找到该动态的视频直链".to_string()),
    }
}

async fn do_jike_topic_search(keywords: &str, load_more_key: Option<String>) -> Result<Value, String> {
    if keywords.trim().is_empty() {
        return Err("搜索关键词不能为空".into());
    }
    let page = jike::jike_topic_search(keywords.to_string(), load_more_key).await?;
    Ok(serde_json::to_value(page).unwrap_or_default())
}

async fn do_jike_topic_feed(topic_id: &str, tab: Option<String>, load_more_key: Option<String>) -> Result<Value, String> {
    if topic_id.trim().is_empty() {
        return Err("圈子 topicId 不能为空".into());
    }
    let page = jike::jike_topic_feed(topic_id.to_string(), tab, load_more_key).await?;
    Ok(serde_json::to_value(page).unwrap_or_default())
}

// ---------- REST 路由 ----------

#[derive(serde::Deserialize)]
pub struct TimelineQuery {
    pub count: Option<u32>,
    pub mentions: Option<bool>,
}

async fn rest_timeline(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<TimelineQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_timeline(&st, q.count.unwrap_or(20), q.mentions.unwrap_or(false)).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_post_status(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<HashMap<String, Value>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let text = body
        .get("text")
        .and_then(|t| t.as_str())
        .unwrap_or_default()
        .to_string();
    match do_post_status(&st, &text).await {
        Ok(v) => Ok(Json(json!({"ok": true, "weibo": v}))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct SearchQuery {
    pub keyword: String,
    pub page: Option<u32>,
}

async fn rest_search(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<SearchQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let page = q.page.unwrap_or(1);
    match mapi::search(&st, &q.keyword, page).await {
        Ok(v) => Ok(Json(serde_json::to_value(&v).unwrap_or_else(|_| json!([])))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct DiscoverQuery {
    pub category: Option<String>,
    pub page: Option<u32>,
}

async fn rest_hot_search(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let cfg = st.cfg();
    match crate::weibo::hot_search(&st, cfg.web_cookie()).await {
        Ok(v) => Ok(Json(serde_json::to_value(&v).unwrap_or_else(|_| json!([])))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_discover(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<DiscoverQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let cat = q.category.as_deref().unwrap_or("hot");
    let page = q.page.unwrap_or(1);
    match mapi::discover_feed(&st, cat, page).await {
        Ok(v) => Ok(Json(serde_json::to_value(&v).unwrap_or_else(|_| json!([])))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_chats(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_chat_list(&st).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct ChatQuery {
    pub id: String,
    /// 历史翻页游标（群 max_mid / 单聊 max_id），不传拉最新一页
    pub cursor: Option<String>,
}

async fn rest_chat_messages(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<ChatQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_chat_messages(&st, &q.id, q.cursor.as_deref()).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct JikeFeedQuery {
    pub load_more_key: Option<String>,
}

async fn rest_jike_feed(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<JikeFeedQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_jike_feed(&st, q.load_more_key).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_jike_recommend(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<JikeFeedQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match crate::jike::get_recommend_feed(q.load_more_key).await {
        Ok(v) => Ok(Json(serde_json::to_value(&v).unwrap_or_else(|_| json!({})))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_jike_post(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<HashMap<String, Value>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let content = body
        .get("content")
        .and_then(|c| c.as_str())
        .unwrap_or_default()
        .to_string();
    let topic_id = body
        .get("topic_id")
        .and_then(|t| t.as_str())
        .map(String::from);
    match do_jike_post(&content, topic_id).await {
        Ok(v) => Ok(Json(json!({"ok": true, "result": v}))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct JikeCommentsQuery {
    pub target_id: String,
    pub target_type: Option<String>,
    pub load_more_key: Option<String>,
}

async fn rest_jike_comments(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<JikeCommentsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_jike_comments(&q.target_id, q.target_type, q.load_more_key).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_jike_comment(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<HashMap<String, Value>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let target_id = body.get("target_id").and_then(|c| c.as_str()).unwrap_or_default();
    let target_type = body.get("target_type").and_then(|t| t.as_str()).map(String::from);
    let content = body.get("content").and_then(|c| c.as_str()).unwrap_or_default();
    let reply_to = body
        .get("reply_to_comment_id")
        .and_then(|r| r.as_str())
        .map(String::from);
    match do_jike_add_comment(target_id, target_type, content, reply_to).await {
        Ok(v) => Ok(Json(json!({"ok": true, "result": v}))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_jike_like(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<HashMap<String, Value>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    let id = body.get("id").and_then(|c| c.as_str()).unwrap_or_default();
    let post_type = body.get("type").and_then(|t| t.as_str()).unwrap_or("ORIGINAL_POST");
    let unlike = body.get("unlike").and_then(|u| u.as_bool()).unwrap_or(false);
    match do_jike_like(id, post_type, unlike).await {
        Ok(v) => Ok(Json(json!({"ok": true, "result": v}))),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct JikeVideoUrlQuery {
    pub id: String,
    pub post_type: Option<String>,
}

async fn rest_jike_video_url(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<JikeVideoUrlQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_jike_video_url(&q.id, q.post_type).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct JikeTopicSearchQuery {
    pub keywords: String,
    pub load_more_key: Option<String>,
}

async fn rest_jike_topic_search(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<JikeTopicSearchQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_jike_topic_search(&q.keywords, q.load_more_key).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

#[derive(serde::Deserialize)]
pub struct JikeTopicFeedQuery {
    pub topic_id: String,
    pub tab: Option<String>,
    pub load_more_key: Option<String>,
}

async fn rest_jike_topic_feed(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<JikeTopicFeedQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    check_auth(&st, &headers)?;
    match do_jike_topic_feed(&q.topic_id, q.tab, q.load_more_key).await {
        Ok(v) => Ok(Json(v)),
        Err(e) => Err((StatusCode::BAD_REQUEST, Json(json!({"error": e})))),
    }
}

async fn rest_health() -> Json<Value> {
    Json(json!({"ok": true, "app": "weibo-mac", "agent": "v1"}))
}

// ---------- JSON-RPC（MCP 简化版） ----------

fn tool_definitions() -> Value {
    json!([
        {
            "name": "get_timeline",
            "description": "获取微博首页时间线（或 @我的提及），返回微博数组",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "count": {"type": "number", "description": "条数，默认 20"},
                    "mentions": {"type": "boolean", "description": "true 时返回 @我的微博"}
                }
            }
        },
        {
            "name": "search_weibo",
            "description": "搜索微博内容，返回微博数组",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "keyword": {"type": "string", "description": "搜索关键词"},
                    "page": {"type": "number", "description": "页码，默认 1"}
                },
                "required": ["keyword"]
            }
        },
        {
            "name": "post_status",
            "description": "发一条微博",
            "inputSchema": {
                "type": "object",
                "properties": {"text": {"type": "string"}},
                "required": ["text"]
            }
        },
        {
            "name": "list_chats",
            "description": "获取私信/群聊会话列表（含未读数）",
            "inputSchema": {"type": "object", "properties": {}}
        },
        {
            "name": "get_chat_messages",
            "description": "获取某个会话的消息记录（返回 {messages, next_cursor, has_more}，messages 旧→新；传 next_cursor 可加载更早的历史）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "chat_id": {"type": "string"},
                    "cursor": {"type": "string", "description": "上一页返回的 next_cursor，用于加载更早消息"}
                },
                "required": ["chat_id"]
            }
        },
        {
            "name": "jike_get_feed",
            "description": "获取即刻关注动态流（Feed）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "load_more_key": {"type": "string", "description": "下一页翻页游标"}
                }
            }
        },
        {
            "name": "jike_create_post",
            "description": "在即刻发布一条新动态",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "content": {"type": "string", "description": "动态文字内容"},
                    "topic_id": {"type": "string", "description": "可选关联圈子话题 ID"}
                },
                "required": ["content"]
            }
        },
        {
            "name": "jike_get_comments",
            "description": "获取即刻动态的评论列表（按热度排序）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target_id": {"type": "string", "description": "动态 ID"},
                    "target_type": {"type": "string", "description": "动态类型，默认 ORIGINAL_POST"},
                    "load_more_key": {"type": "string", "description": "翻页游标"}
                },
                "required": ["target_id"]
            }
        },
        {
            "name": "jike_add_comment",
            "description": "在即刻发表评论或回复某条评论",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target_id": {"type": "string", "description": "动态 ID"},
                    "target_type": {"type": "string", "description": "动态类型，默认 ORIGINAL_POST"},
                    "content": {"type": "string", "description": "评论内容"},
                    "reply_to_comment_id": {"type": "string", "description": "回复的目标评论 ID"}
                },
                "required": ["target_id", "content"]
            }
        },
        {
            "name": "jike_like_post",
            "description": "点赞或取消点赞即刻动态",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "动态 ID"},
                    "type": {"type": "string", "description": "动态类型，如 ORIGINAL_POST / REPOST"},
                    "unlike": {"type": "boolean", "description": "是否取消点赞，默认 false"}
                },
                "required": ["id"]
            }
        },
        {
            "name": "jike_video_url",
            "description": "通过即刻动态 ID 获取视频的高清播放直链 (mp4)",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "即刻动态 ID"},
                    "type": {"type": "string", "description": "动态类型，默认 ORIGINAL_POST"}
                },
                "required": ["id"]
            }
        },
        {
            "name": "jike_topic_search",
            "description": "搜索即刻的圈子与话题 ID，支持关键词检索圈子简介、订阅人数和封面图",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "keywords": {"type": "string", "description": "搜索关键词，如「开源」「程序员」「AI」"},
                    "load_more_key": {"type": "string", "description": "翻页游标"}
                },
                "required": ["keywords"]
            }
        },
        {
            "name": "jike_topic_feed",
            "description": "拉取指定即刻圈子/话题的精选或广场最新动态列表（包含正文、配图列表、作者信息、点赞互动数据）",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "topic_id": {"type": "string", "description": "即刻圈子/话题的 ID（可使用 jike_topic_search 搜索获取）"},
                    "tab": {"type": "string", "description": "动态分类：selected（精选/推荐，默认）、square（广场/最新）"},
                    "load_more_key": {"type": "string", "description": "翻页游标"}
                },
                "required": ["topic_id"]
            }
        }
    ])
}

async fn call_tool(state: &Arc<AppState>, name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "get_timeline" => {
            let count = args.get("count").and_then(|c| c.as_u64()).unwrap_or(20) as u32;
            let mentions = args.get("mentions").and_then(|m| m.as_bool()).unwrap_or(false);
            do_timeline(state, count, mentions).await
        }
        "search_weibo" => {
            let kw = args
                .get("keyword")
                .and_then(|v| v.as_str())
                .ok_or("缺少 keyword 参数")?;
            let page = args
                .get("page")
                .and_then(|v| v.as_u64())
                .unwrap_or(1) as u32;
            let list = mapi::search(state, kw, page).await?;
            serde_json::to_value(&list).map_err(|e| e.to_string())
        }
        "post_status" => {
            let text = args.get("text").and_then(|t| t.as_str()).unwrap_or_default();
            let v = do_post_status(state, text).await?;
            Ok(json!({"ok": true, "weibo": v}))
        }
        "list_chats" => do_chat_list(state).await,
        "get_chat_messages" => {
            let id = args.get("chat_id").and_then(|i| i.as_str()).unwrap_or_default();
            let cursor = args.get("cursor").and_then(|c| c.as_str());
            do_chat_messages(state, id, cursor).await
        }
        "jike_get_feed" => {
            let key = args.get("load_more_key").and_then(|k| k.as_str()).map(String::from);
            do_jike_feed(state, key).await
        }
        "jike_create_post" => {
            let content = args.get("content").and_then(|c| c.as_str()).unwrap_or_default();
            let topic_id = args.get("topic_id").and_then(|t| t.as_str()).map(String::from);
            do_jike_post(content, topic_id).await
        }
        "jike_get_comments" => {
            let target_id = args.get("target_id").and_then(|t| t.as_str()).unwrap_or_default();
            let target_type = args.get("target_type").and_then(|t| t.as_str()).map(String::from);
            let key = args.get("load_more_key").and_then(|k| k.as_str()).map(String::from);
            do_jike_comments(target_id, target_type, key).await
        }
        "jike_add_comment" => {
            let target_id = args.get("target_id").and_then(|t| t.as_str()).unwrap_or_default();
            let target_type = args.get("target_type").and_then(|t| t.as_str()).map(String::from);
            let content = args.get("content").and_then(|c| c.as_str()).unwrap_or_default();
            let reply_to = args.get("reply_to_comment_id").and_then(|r| r.as_str()).map(String::from);
            do_jike_add_comment(target_id, target_type, content, reply_to).await
        }
        "jike_like_post" => {
            let id = args.get("id").and_then(|i| i.as_str()).unwrap_or_default();
            let post_type = args.get("type").and_then(|t| t.as_str()).unwrap_or("ORIGINAL_POST");
            let unlike = args.get("unlike").and_then(|u| u.as_bool()).unwrap_or(false);
            do_jike_like(id, post_type, unlike).await
        }
        "jike_video_url" => {
            let id = args.get("id").and_then(|i| i.as_str()).unwrap_or_default();
            let post_type = args.get("type").and_then(|t| t.as_str()).map(String::from);
            do_jike_video_url(id, post_type).await
        }
        "jike_topic_search" => {
            let keywords = args.get("keywords").and_then(|k| k.as_str()).unwrap_or_default();
            let key = args.get("load_more_key").and_then(|k| k.as_str()).map(String::from);
            do_jike_topic_search(keywords, key).await
        }
        "jike_topic_feed" => {
            let topic_id = args.get("topic_id").and_then(|t| t.as_str()).unwrap_or_default();
            let tab = args.get("tab").and_then(|t| t.as_str()).map(String::from);
            let key = args.get("load_more_key").and_then(|k| k.as_str()).map(String::from);
            do_jike_topic_feed(topic_id, tab, key).await
        }
        _ => Err(format!("未知工具：{name}")),
    }
}

async fn rest_rpc(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<Value>,
) -> Json<Value> {
    if let Err(e) = check_auth(&st, &headers) {
        return e.1;
    }
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");

    let result: Result<Value, String> = match method {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "weibo-mac-agent", "version": "0.1.0"}
        })),
        "tools/list" => Ok(json!({"tools": tool_definitions()})),
        "tools/call" => {
            let name = req
                .pointer("/params/name")
                .and_then(|n| n.as_str())
                .unwrap_or_default()
                .to_string();
            let args = req
                .pointer("/params/arguments")
                .cloned()
                .unwrap_or(json!({}));
            match call_tool(&st, &name, &args).await {
                Ok(v) => Ok(json!({"content": [{"type": "text", "text": v.to_string()}]})),
                Err(e) => Err(e),
            }
        }
        _ => Err(format!("未知方法：{method}")),
    };

    match result {
        Ok(r) => Json(json!({"jsonrpc": "2.0", "id": id, "result": r})),
        Err(e) => Json(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": e}})),
    }
}

// ---------- 启动 ----------

pub async fn start(state: Arc<AppState>, port: u16) {
    let app = Router::new()
        .route("/health", get(rest_health))
        .route("/timeline", get(rest_timeline))
        .route("/search", get(rest_search))
        .route("/hot_search", get(rest_hot_search))
        .route("/discover", get(rest_discover))
        .route("/status", post(rest_post_status))
        .route("/chats", get(rest_chats))
        .route("/chat", get(rest_chat_messages))
        .route("/jike/feed", get(rest_jike_feed))
        .route("/jike/recommend", get(rest_jike_recommend))
        .route("/jike/post", post(rest_jike_post))
        .route("/jike/comments", get(rest_jike_comments))
        .route("/jike/comment", post(rest_jike_comment))
        .route("/jike/like", post(rest_jike_like))
        .route("/jike/video_url", get(rest_jike_video_url))
        .route("/jike/topics", get(rest_jike_topic_search))
        .route("/jike/topic_feed", get(rest_jike_topic_feed))
        .route("/rpc", post(rest_rpc))
        .with_state(state);

    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => {
            eprintln!("[agent] listening on http://{addr}");
            if let Err(e) = axum::serve(listener, app).await {
                eprintln!("[agent] server error: {e}");
            }
        }
        Err(e) => eprintln!("[agent] 无法绑定 {addr}：{e}"),
    }
}
