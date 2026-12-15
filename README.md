# 微博简 · WeiboLite

> 一个为 macOS 打造的极简原生客户端：**微博 + 即刻**双平台聚合阅读，附带一个为 AI Agent 准备的本地服务接口。

基于 **Tauri 2 + React 19 + Rust** 构建，约 6 MiB 安装包，原生毛玻璃侧边栏、系统级深浅色、SF 风格线性图标，几乎零学习成本。

> ⚠️ 这是一个**第三方非官方客户端**，仅供个人学习与技术研究使用。请使用你自己的账号凭据，遵守微博 / 即刻的用户协议。

---

## ✨ 特性

### 阅读体验
- **混合时间线**：微博关注流与即刻关注流按时间倒序混排，一条时间线刷完两个平台，卡片右上角标注来源。
- **纯净信息流**：过滤推广与营销卡片，支持九宫格 / 视频 / 转发引用排版。
- **发现与推荐**：实时微博热搜榜（热 / 新 / 沸 / 爆角标）+ 多频道推荐流（热门 / 科技 / 财经 / 数码 / 社会 / 搞笑）+ 即刻推荐发现流。
- **即刻圈子**：圈子搜索、精选 / 广场动态流、圈内无限翻页。
- **沉浸式详情**：站内微博详情、用户主页、圈子浮层，短链（`t.cn`）自动识别并内嵌打开，不跳浏览器。

### 群聊与私信（重度增强）
- **统一会话流**：网页端私信与微博群聊整合为双栏工作台，支持置顶 / 静音 / 未读筛选 / 群主单独未读气泡。
- **引用双向跳转**：自动解析移动端与网页端多层引用（含 `@原作者`、多种分隔线），点击定位原消息并可一键跳回；长引用支持原地展开全文。
- **防撤回**：本地归档留底，对方撤回后仍可看到原文并标注「已撤回」；后台轻量巡检（间隔可调）。
- **防秒删 / 防编辑**：浏览过的微博自动快照，被删或转私密时回退本地快照，被编辑时提供「展开对比历史版本」。
- **会话内搜索**：按正文关键词 + 发送者昵称 + 日期区间 + 仅群主 + 仅已撤回组合检索。
- **群资料面板**：群号、成员数、群公告、群成员网格（群主 / 管理员 / 特别关注排序）、共享图片与链接汇总。
- **系统消息过滤**：可屏蔽入群 / 升级 / 早鸟打卡 / 系统通知等噪音。
- **图片**：点击大图灯箱，支持左右切图、长图滚动缩放、`⌘C` 复制图片到剪贴板（原生 NSPasteboard）。

### 桌面原生交互
- 毛玻璃侧边栏（`NSVisualEffectView`）+ 统一 52px 工具栏 + macOS Segmented Control。
- 完整菜单栏与快捷键：`⌘1`~`⌘4` 切视图、`⌘N` 发动态（Sheet 弹窗）、`⌘R` 刷新、`⌘F` 搜索、`⌥⌘S` 折叠侧边栏、`Esc` 返回。
- 右键上下文菜单（复制正文 / 复制链接 / 浏览器打开 / 查看作者 / 预览大图）。
- 外观三档（跟随系统 / 浅色 / 深色）、阅读密度三档。

### 本地 Agent 接口
App 运行时会启动一个仅监听 `127.0.0.1:27149` 的本地服务，同时提供 **REST** 与 **MCP JSON-RPC 2.0** 两种协议，任何 Agent（Claude Desktop / DeepSeek Harness / 自定义脚本）均可接入。

---

## 🛠️ 技术栈

```
┌──────────────────────────────────────────────────────────┐
│                    WeiboLite (macOS)                     │
├────────────────────────────┬─────────────────────────────┤
│  React 19 + TypeScript     │   Rust · Tauri 2            │
│  Vite 8                    │   reqwest / axum / serde    │
│  - Timeline / Chats        │   - weibo.rs  时间线 & 发博 │
│  - JikeView / Search       │   - mapi.rs   m.weibo.cn    │
│  - Lightbox / Inspector    │   - webdm.rs  私信 & 群聊   │
│                            │   - jike.rs   即刻          │
│                            │   - archive.rs 本地归档     │
│                            │   - agent.rs  本地服务      │
└────────────────────────────┴─────────────────────────────┘
```

- **前端**：React 19、TypeScript、Vite 8，自研 CSS 设计令牌（明暗双主题）。
- **后端**：Rust 2024 edition、Tauri 2、`reqwest`、`axum`、`serde`。
- **图片**：自定义 `weiboimg://` 协议做反盗链代理（带 Referer / Cookie 与 LRU 内存缓存）。

---

## 🚀 构建

### 环境要求
- macOS 12+
- Node.js ≥ 18（建议 20+）、pnpm ≥ 9
- Rust ≥ 1.78

### 开发模式
```bash
pnpm install
pnpm tauri dev
```

### 生产打包
```bash
pnpm tauri build --bundles app    # 只出 .app（推荐）
# 或：pnpm tauri build             # 连 DMG 一起打
```

产物：`src-tauri/target/release/bundle/macos/weibo-mac.app`

### 安装到系统
```bash
pkill -f "weibo-mac.app/Contents/MacOS" ; sleep 1
rm -rf /Applications/weibo-mac.app          # 必须先删，避免 cp -R 变成嵌套目录
cp -R src-tauri/target/release/bundle/macos/weibo-mac.app /Applications/
xattr -cr /Applications/weibo-mac.app
open /Applications/weibo-mac.app
```

> 💡 **不要只跑 `cargo build`**：前端资源是通过 `tauri-build` 的 codegen 内嵌进二进制的，
> 只编 Rust 会保留旧的前端 hash，启动直接白屏。改动前端后必须走完整的 `pnpm tauri build`。

---

## 🔑 登录与配置

所有凭据**只保存在本机**（`~/Library/Application Support/<bundle-id>/config.json`），不上传任何服务器。

1. **微博**
   - 打开 App → 设置 → 「一键登录微博」，在弹窗内完成登录。
   - App 会自动读取 webview 的 cookie 存储（含 httpOnly 的 `SUB`），并同步 `m.weibo.cn` 与 `weibo.com` 两个域的会话，合并为单条 cookie 保存。
   - 也可手动粘贴浏览器 `Cookie` 请求头。
2. **即刻**
   - 打开 App → 设置 → 即刻账号 → 「扫码登录」，在弹窗内用即刻 App 扫码；凭据保存在 App 数据目录的 `jike_account.json`（权限 0600）。
   - 未在 App 内登录时，会复用本机已有的 `~/.config/jike-cli/config.json` 凭据。
   - access token 过期时自动刷新并回写对应的凭据文件。
3. **Agent 服务**
   - 默认监听 `127.0.0.1:27149`，可选 Bearer Token 鉴权。

---

## 🤖 Agent 接口

### REST

| 端点 | 方法 | 说明 |
|---|---|---|
| `/health` | GET | 健康检查 |
| `/timeline` | GET | 首页关注流 / @我（`?count=20&mentions=false`） |
| `/status` | POST | 发一条微博（`{"text": "..."}`） |
| `/search` | GET | 搜索微博（`?q=关键词&page=1`） |
| `/hot_search` | GET | 微博实时热搜榜 |
| `/discover` | GET | 推荐信息流（`?channel=hot`） |
| `/chats` | GET | 群聊 / 私信会话列表 |
| `/chat` | GET | 指定会话消息（`?id=xxx&cursor=`） |

### MCP JSON-RPC 2.0（`POST /rpc`）

`tools/list` 与 `tools/call` 支持的工具：

| 工具 | 说明 |
|---|---|
| `get_timeline` | 读取时间线或 @提及 |
| `post_status` | 发布微博 |
| `search_weibo` | 搜索微博 |
| `list_chats` | 列出全部会话 |
| `get_chat_messages` | 读取指定会话消息 |
| `jike_get_feed` | 即刻关注流 |
| `jike_create_post` | 发布即刻动态 |
| `jike_get_comments` | 即刻评论列表 |
| `jike_add_comment` | 发表即刻评论 |
| `jike_like_post` | 即刻点赞 |
| `jike_topic_search` | 即刻圈子搜索 |
| `jike_topic_feed` | 即刻圈子动态流 |
| `jike_video_url` | 解析即刻视频直链 |

示例：
```bash
curl http://127.0.0.1:27149/health
curl "http://127.0.0.1:27149/timeline?count=10"
curl -X POST http://127.0.0.1:27149/status \
     -H "Content-Type: application/json" \
     -d '{"text": "来自 WeiboLite Agent 的一条动态 ✨"}'
```

---

## 📄 说明

- 本项目不提供、不分发任何账号凭据，也不包含任何用户数据。
- 微博 / 即刻的接口与页面结构可能随时变更，如遇失效请提 issue。

## License

MIT
