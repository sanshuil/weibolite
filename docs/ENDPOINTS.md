# 微博 Web API 端点地图（已实测验证 2026-11-20）

全部用 weibo.com 网页 cookie（配置里的 `cookie` 字段）即可调用，无需 OAuth。
通用参数：`source=209678993`（官方 webchat appkey）+ `t=<毫秒时间戳>`。

## 时间线 + 发博（m.weibo.cn，UA 用移动端 iPhone Safari）

| 用途 | 方法 | URL | 说明 |
|---|---|---|---|
| 首页关注流 | GET | `https://m.weibo.cn/api/container/getIndex?containerid=102803` | `data.cards[].mblog`；分页 `since_id`（取 `data.cardlistInfo.since_id`） |
| 登录态/st | GET | `https://m.weibo.cn/api/config` | `data.st`（发博必带）、`data.uid`、`data.login` |
| 发微博 | POST | `https://m.weibo.cn/api/statuses/update` | 表单 `content` + `st`（空 content 报 errno 100013 参数缺失 → 端点存在） |
| 长文展开 | GET | `https://m.weibo.cn/statuses/extend?id=<mblog id>` | `data.longTextContent` |

### mblog 关键字段
`id` `bid` `text`(HTML) `raw_text`(纯文本) `source` `created_at`(英文格式)
`user{id, screen_name, avatar_hd}` `pic_ids` `pics[].url` `retweeted_status{...}`
`reposts_count` `comments_count` `attitudes_count` `isLongText` `region_name`

## 私信 + 群聊（api.weibo.com/webim，UA 用桌面 Chrome，Referer https://api.weibo.com/chat/）

| 用途 | 方法 | URL | 说明 |
|---|---|---|---|
| 会话列表 | GET | `https://api.weibo.com/webim/2/direct_messages/contacts.json?special_source=3&count=20` | `contacts[]{unread_count, message{...}, user{...}}`；含群聊（recipient_id 为群 id） |
| 单聊历史 | GET | `https://api.weibo.com/webim/2/direct_messages/conversation.json?uid=<uid>&count=10&page=1` | 分页 previous_cursor/next_cursor |
| 发私信 | POST | `https://api.weibo.com/webim/2/direct_messages/new.json` | form-urlencoded；群用 `togid`、单聊用 `touid` |
| 群列表 | GET | `https://api.weibo.com/webim/groupchat/query_join_groups.json` | `join_groups[]{id(16位), name, avatar, avatar_s}` |
| 群消息 | GET | `https://api.weibo.com/webim/groupchat/query_messages.json?convert_emoji=1&query_sender=1&id=<gid>&count=10&page=1` | ⚠️ 参数名是 **id** 不是 gid！`messages[]{type, content, from_uid, from_user{screen_name, avatar_large}}`、`last_read_mid` |

### message/contacts 关键字段
`message`: `idstr` `text` `created_at` `sender_id` `sender_screen_name` `recipient_id` `dm_type`
`user`: 微博用户对象（screen_name 等）
群消息 `type` 321 为普通文本；发送者 `from_user.screen_name`

## 已废弃/错误路径（不要再试）
- `weibo.com/ajax/message/*` 全部 404；`/ajax/message/msgList` 是消息中心（@/评论/赞）非私信
- `recent_messages.json` 固定返回 20099 "not allow to access"
- 群消息参数用 `gid=` 会报 `21297 invalid parameter: id is required!`
