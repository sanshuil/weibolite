// 对后端 Tauri 命令的统一封装
import { invoke } from "@tauri-apps/api/core";
import type {
  AgentStatus,
  ArchiveStats,
  ChatItem,
  ChatMessage,
  ChatPage,
  ChatSearchRequest,
  CommentItem,
  Config,
  FilteredUser,
  FollowingPage,
  HotSearchItem,
  JikeAccount,
  JikeCommentsPage,
  JikeFeedPage,
  JikeNotificationItem,
  JikePostItem,
  JikeTopic,
  JikeTopicPage,
  JikeTopicSearchPage,
  ResolvedLink,
  TimelinePage,
  UserBrief,
  UserPage,
  WeiboItem,
} from "./types";

export const api = {
  getConfig: () => invoke<Config>("get_config"),
  saveConfig: (config: Config) => invoke<void>("save_config", { config }),
  openLoginWindow: () => invoke<void>("open_login_window"),
  /** 关注流时间线分页：page 为空拉第一页，否则拉下一页 */
  getTimeline: (page?: number) =>
    invoke<TimelinePage>("get_timeline", { page: page ?? null }),
  getMentions: () => invoke<WeiboItem[]>("get_mentions"),
  postStatus: (text: string) => invoke<void>("post_status", { text }),
  getChats: () => invoke<ChatItem[]>("get_chats"),
  /** 打开会话后上报已读（清服务端未读角标） */
  markChatRead: (chatId: string) => invoke<void>("mark_chat_read", { chatId }),
  /** cursor 为空拉最新一页；传上一页的 next_cursor 加载更早的历史 */
  getChatMessages: (chatId: string, cursor?: string) =>
    invoke<ChatPage>("get_chat_messages", { chatId, cursor: cursor ?? null }),
  sendChatMessage: (chatId: string, text: string) =>
    invoke<void>("send_chat_message", { chatId, text }),
  /** 本地归档多维检索（内容 / 发送者昵称 / 日期 / 群主 / 已撤回） */
  searchChatArchive: (req: ChatSearchRequest) =>
    invoke<ChatMessage[]>("search_chat_archive", { req }),
  /** 拉取指定历史消息周围的本地归档上下文（用于引用/搜索结果跳转） */
  getChatContextAround: (
    chatId: string,
    targetMsgId: string,
    before = 15,
    after = 20
  ) =>
    invoke<ChatMessage[]>("get_chat_context_around", {
      chatId,
      targetMsgId,
      before,
      after,
    }),
  /** 按引用作者+引文片段在本地归档中反查原消息 ID */
  findQuotedMessage: (
    chatId: string,
    beforeMsgId: string,
    author: string,
    snippet: string
  ) =>
    invoke<string | null>("find_quoted_message", {
      chatId,
      beforeMsgId,
      author,
      snippet,
    }),
  /** 切换群内特别关注成员（享受和群主同等的单独未读气泡与筛选） */
  toggleWatchedMember: (chatId: string, uid: string) =>
    invoke<string[]>("toggle_watched_member", { chatId, uid }),
  getWatchedMembers: (chatId: string) =>
    invoke<string[]>("get_watched_members", { chatId }),
  getArchiveStats: () => invoke<ArchiveStats>("get_archive_stats"),
  /** 搜索微博 */
  searchWeibo: (keyword: string, page?: number) =>
    invoke<WeiboItem[]>("search_weibo", { keyword, page }),
  /** 微博实时热搜榜 */
  getHotSearch: () => invoke<HotSearchItem[]>("get_hot_search"),
  /** 微博发现 / 推荐信息流（category: hot/tech/finance/digital/social/funny） */
  getDiscoverFeed: (category?: string, page?: number) =>
    invoke<WeiboItem[]>("get_discover_feed", {
      category: category ?? "hot",
      page: page ?? 1,
    }),
  /** 点赞 */
  likeWeibo: (id: string) => invoke<void>("like_weibo", { id }),
  /** 评论（回复）一条微博 */
  commentWeibo: (id: string, text: string) =>
    invoke<void>("comment_weibo", { id, text }),
  /** 读取评论列表 */
  getComments: (id: string) => invoke<CommentItem[]>("get_comments", { id }),
  /** 关注 / 取关 */
  setFollow: (uid: string, follow: boolean) =>
    invoke<void>("set_follow", { uid, follow }),
  /** 关注列表检查：拉取某用户可见关注列表的一页 */
  getFollowingPage: (uid: string, page: number) =>
    invoke<FollowingPage>("get_following_page", { uid, page }),
  /** 拉取微博官方屏蔽名单的一页（本地屏蔽降噪：一键导入用） */
  getFilteredUsers: (page: number) =>
    invoke<[FilteredUser[], boolean]>("get_filtered_users", { page }),
  /** 展开长文全文（传回纯文本，带换行） */
  getFullText: (id: string) => invoke<string>("get_full_text", { id }),
  /** 展开转发原微博全文（优先用 retweetedId，缺失时自动通过 parentId 反查） */
  getRetweetedFullText: (parentId: string, retweetedId?: string | null) =>
    invoke<string>("get_retweeted_full_text", {
      parentId,
      retweetedId: retweetedId ?? null,
    }),
  /** 获取单条微博详情 */
  getWeiboDetail: (id: string) => invoke<WeiboItem>("get_weibo_detail", { id }),
  /** 用户主页首页（资料 + 第一页微博） */
  getUserPage: (uid: string) => invoke<UserPage>("get_user_page", { uid }),
  /** 用户主页微博翻页（sinceId 传上一页返回值，空串=没有更多） */
  getUserTimeline: (uid: string, sinceId: string) =>
    invoke<UserPage>("get_user_timeline", { uid, sinceId }),
  /** 解析短链接 / 识别链接归属（站内单条/用户/话题/外链） */
  resolveLink: (url: string) => invoke<ResolvedLink>("resolve_link", { url }),
  /** 用系统浏览器打开外部链接 */
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  /** 下载（或走本地缓存）并将图片直接写入 macOS 系统剪贴板 */
  copyImageToClipboard: (url: string, fallbackUrl?: string | null) =>
    invoke<void>("copy_image_to_clipboard", {
      url,
      fallbackUrl: fallbackUrl || null,
    }),
  /** 下载私信/群聊附件到 ~/Downloads（带登录 Cookie） */
  downloadChatFile: (url: string, suggestedName?: string, choosePath?: boolean) =>
    invoke<string>("download_chat_file", {
      url,
      suggestedName: suggestedName ?? null,
      choosePath: choosePath ?? false,
    }),
  /** 同步原生 macOS 窗口外观（light | dark | system） */
  setWindowTheme: (theme: string) => invoke<void>("set_window_theme", { theme }),
  /** 获取当前登录微博用户的头像与昵称 */
  getCurrentUser: () => invoke<UserBrief | null>("get_current_user"),
  /** 批量获取群主/管理员头像与昵称 */
  getUsersBrief: (uids: string[]) => invoke<UserBrief[]>("get_users_brief", { uids }),
  /** 昵称 → uid（点 @提及 / 评论者进主页用） */
  resolveUser: (name: string) => invoke<string>("resolve_user", { name }),
  /** 立即校验 Cookie 有效性（设置页保存后反馈） */
  checkCookie: () =>
    invoke<{ ok: boolean; uid: string; error: string; keys: string[]; has_sub: boolean }>(
      "check_cookie"
    ),
  agentStatus: () => invoke<AgentStatus>("agent_status"),
  // 即刻集成端点
  jikeGetAccount: () => invoke<JikeAccount | null>("jike_get_account"),
  /** 打开即刻网页版扫码登录窗口，结果通过 `jike-login-done` 事件回传 */
  openJikeLoginWindow: () => invoke<void>("open_jike_login_window"),
  /** 退出 App 内的即刻登录（不影响 jike-cli 配置） */
  jikeLogout: () => invoke<void>("jike_logout"),
  jikeGetFollowingFeed: (loadMoreKey?: string | null) =>
    invoke<JikeFeedPage>("jike_get_following_feed", { loadMoreKey: loadMoreKey || null }),
  jikeGetRecommendFeed: (loadMoreKey?: string | null) =>
    invoke<JikeFeedPage>("jike_get_recommend_feed", { loadMoreKey: loadMoreKey || null }),
  jikeGetSnapshot: (id: string) => invoke<JikePostItem | null>("jike_get_snapshot", { id }),
  jikeGetNotifications: (loadMoreKey?: string | null) =>
    invoke<JikeNotificationItem[]>("jike_get_notifications", { loadMoreKey: loadMoreKey || null }),
  jikeCreatePost: (content: string, topicId?: string | null) =>
    invoke<any>("jike_create_post", { content, topicId: topicId || null }),
  jikeLikePost: (postId: string, postType: string) =>
    invoke<any>("jike_like_post", { postId, postType }),
  jikeUnlikePost: (postId: string, postType: string) =>
    invoke<any>("jike_unlike_post", { postId, postType }),
  jikeGetComments: (targetId: string, targetType?: string | null, loadMoreKey?: string | null) =>
    invoke<JikeCommentsPage>("jike_get_comments", {
      targetId,
      targetType: targetType || null,
      loadMoreKey: loadMoreKey || null,
    }),
  jikeAddComment: (
    targetId: string,
    content: string,
    replyToCommentId?: string | null,
    targetType?: string | null
  ) =>
    invoke<any>("jike_add_comment", {
      targetId,
      targetType: targetType || null,
      content,
      replyToCommentId: replyToCommentId || null,
    }),
  jikeLikeComment: (commentId: string, targetType?: string | null) =>
    invoke<any>("jike_like_comment", { commentId, targetType: targetType || null }),
  jikeUnlikeComment: (commentId: string, targetType?: string | null) =>
    invoke<any>("jike_unlike_comment", { commentId, targetType: targetType || null }),
  jikeGetVideoUrl: (postId: string, postType?: string | null) =>
    invoke<string | null>("jike_get_video_url", { postId, postType: postType || null }),
  /** 搜索即刻圈子 */
  jikeTopicSearch: (keywords: string, loadMoreKey?: string | null) =>
    invoke<JikeTopicSearchPage>("jike_topic_search", {
      keywords,
      loadMoreKey: loadMoreKey || null,
    }),
  /** 拉取即刻圈子动态（tab: selected=精选 / square=广场） */
  jikeTopicFeed: (topicId: string, tab?: string | null, loadMoreKey?: string | null) =>
    invoke<JikeTopicPage>("jike_topic_feed", {
      topicId,
      tab: tab || null,
      loadMoreKey: loadMoreKey || null,
    }),
  /** 获取单条即刻动态详情（站内「查看原动态」浮层用，已删除时回退本地快照） */
  jikeGetPostDetail: (id: string, postType?: string | null) =>
    invoke<JikePostItem>("jike_get_post_detail", { id, postType: postType || null }),
  /** 拉取当前账号线上已加入/收藏的圈子列表 */
  jikeListSubscribedTopics: (loadMoreKey?: string | null) =>
    invoke<JikeTopicSearchPage>("jike_list_subscribed_topics", {
      loadMoreKey: loadMoreKey || null,
    }),
  /** 拉取线上置顶常用圈子列表 */
  jikeListShortcutTopics: () => invoke<JikeTopic[]>("jike_list_shortcut_topics"),
  /** 获取单个圈子详情（含实时图标、订阅人数、收藏/置顶状态） */
  jikeGetTopicDetail: (topicId: string) =>
    invoke<JikeTopic>("jike_get_topic_detail", { topicId }),
  /** 切换线上圈子收藏/加入状态 */
  jikeSetTopicSubscription: (topicId: string, subscribed: boolean) =>
    invoke<boolean>("jike_set_topic_subscription", { topicId, subscribed }),
  /** 切换线上圈子置顶常用状态 */
  jikeSetTopicShortcut: (topicId: string, pinned: boolean) =>
    invoke<boolean>("jike_set_topic_shortcut", { topicId, pinned }),
};

/**
 * 新浪图床与多媒体资源对非白名单 Referer / 未带 Cookie 会 403，
 * 图片、视频与私信多媒体走 Rust 侧 weiboimg:// 代理，自动注入 Referer 与会话凭证。
 */
export function imgProxy(u?: string | null): string {
  if (!u) return "";
  if (
    u.startsWith("http") &&
    (u.includes("sinaimg.cn") ||
      u.includes("sinajs.cn") ||
      u.includes("upload.api.weibo.com") ||
      u.includes("weibocdn.com") ||
      u.includes("video.weibo.com"))
  ) {
    return `weiboimg://localhost/${encodeURIComponent(u)}`;
  }
  return u;
}

/**
 * 即刻图片列表/网格缩略图派生：
 * 即刻 CDN（七牛 imageMogr2）默认 middlePicUrl 为 1500x2000，单图常达数百 KB；
 * 网格展示时按需缩至 480x480 / 720x720，体积直降约 80%~90%，点开灯箱再以缩略图秒显并无缝切原图。
 * 跳过 GIF 动图、带签名参数以及原本尺寸已足够小的 URL。
 */
export function jikeThumb(u?: string | null, maxSize = 480): string {
  if (!u) return "";
  if (
    !u.includes("ruguoapp.com") ||
    !u.includes("imageMogr2") ||
    /[?&]token=/i.test(u) ||
    /\.gif(\?|$)/i.test(u)
  ) {
    return u;
  }
  return u.replace(/\/thumbnail\/(\d+)x(\d+)/, (full, wStr, hStr) => {
    const w = Number(wStr);
    const h = Number(hStr);
    if (!Number.isFinite(w) || !Number.isFinite(h) || Math.max(w, h) <= maxSize) {
      return full;
    }
    return `/thumbnail/${maxSize}x${maxSize}`;
  });
}

/**
 * 即刻原图地址：middlePicUrl 本质是 picUrl + imageMogr2 缩放参数，
 * 去掉查询串即可拿到未压缩原图（带签名 token 的保持原样）。
 */
export function jikeOriginalPic(u?: string | null): string {
  if (!u) return "";
  if (!u.includes("ruguoapp.com") || !u.includes("imageMogr2")) return u;
  if (/[?&]token=/i.test(u)) return u;
  const q = u.indexOf("?");
  return q >= 0 ? u.slice(0, q) : u;
}

/** 把各种时间表示统一解析成毫秒时间戳（解析失败返回 0）
 *  支持：微博全格式 "Fri Nov 20 16:38:01 +0800 2026"、秒/毫秒时间戳字符串、
 *  以及 JS 原生能解析的格式 */
export function weiboTime(raw: string): number {
  if (!raw) return 0;
  // 纯数字：群消息是秒级时间戳（10 位），毫秒是 13 位
  if (/^\d{10,13}$/.test(raw)) {
    const n = Number(raw);
    return raw.length > 10 ? n : n * 1000;
  }
  const d = Date.parse(raw);
  if (!Number.isNaN(d)) return d;
  // 手动解析 "Fri Nov 20 16:38:01 +0800 2026"（部分 WebView 的 Date.parse 不认）
  const m = raw.match(
    /^(\w{3})\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+([+-]\d{4})\s+(\d{4})$/
  );
  if (m) {
    const months: Record<string, number> = {
      Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
      Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
    };
    const mo = months[m[2]];
    if (mo !== undefined) {
      const tz = m[7];
      const off =
        (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5))) *
        (tz[0] === "-" ? -1 : 1) *
        60000;
      return (
        Date.UTC(+m[8], mo, +m[3], +m[4], +m[5], +m[6]) - off
      );
    }
  }
  return 0;
}

/** 时间字符串转可读文本 */
export function prettyTime(raw: string): string {
  if (!raw) return "";
  const ts = weiboTime(raw);
  if (!ts) return raw;
  const now = Date.now();
  const diff = Math.floor((now - ts) / 1000);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 按发布时间倒序排序（新→旧） */
export function sortByTimeDesc(items: WeiboItem[]): WeiboItem[] {
  return [...items].sort((a, b) => weiboTime(b.created_at) - weiboTime(a.created_at));
}

/** 聊天消息按天分组的分隔条文案：今天 / 昨天 / x月x日 */
export function dayLabel(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const t = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const yest = new Date(t);
  yest.setDate(t.getDate() - 1);
  if (sameDay(d, t)) return "今天";
  if (sameDay(d, yest)) return "昨天";
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export interface WeiboQuoteItem {
  author: string;
  text: string;
  images: string[];
}

export interface ParsedWeiboMessage {
  mainText: string;
  latestAuthor?: string;
  quotes: WeiboQuoteItem[];
}

const QUOTE_IMG_REGEX = /(https?:\/\/[^\s'"]+(?:sinaimg\.cn[^\s'"]*|\.(?:png|jpe?g|gif|webp)(?:\?[^\s'"]*)?))/gi;

// 微博昵称字符集：支持中英文、数字、_ - . · 等，排除空白、冒号、常见标点与引号
const WEIBO_HANDLE_BODY = "[^\\s:：,，。！？!?；;、()（）\\[\\]【】「」“”\"'<>/@]{1,32}";
// 网页端/系统显式标注的被引用层原作者：必须以 @ 开头且紧跟冒号（区分正文里的 "@某人 说话"）
const EXPLICIT_QUOTE_AUTHOR_RE = new RegExp(`^@(${WEIBO_HANDLE_BODY})\\s*[:：]\\s*([\\s\\S]*)$`);
// 移动端回复自动插入的被回复人前缀：@昵称 + 空白 + 回复正文（@昵称 指向的是上一层引用的作者）
const LEADING_REPLY_MENTION_RE = new RegExp(`^@(${WEIBO_HANDLE_BODY})[ \\t]+([\\s\\S]+)$`);
// 部分客户端/用户把 @被回复人 放在回复末尾（如 "...有关系吗@黄健楸"）
const TRAILING_REPLY_MENTION_RE = new RegExp(`@(${WEIBO_HANDLE_BODY})\\s*$`);
// 微博引用分隔线：--- / - - - / ——— / ─── / ___
const QUOTE_SEP_GLOBAL_RE = /[」”]\s*[\r\n]*\s*(?:[-—─_－]\s*){3,}[\r\n]*\s*/;
const QUOTE_SEP_LEADING_RE = /^[」”]\s*[\r\n]*\s*(?:[-—─_－]\s*){3,}[\r\n]*\s*/;

function extractMediaFromQuoteText(raw: string): { cleanText: string; images: string[] } {
  const images: string[] = [];
  const clean = raw.replace(QUOTE_IMG_REGEX, (url) => {
    images.push(url);
    return "";
  }).trim();
  const cleanWithoutTag = clean.replace(/\[图片\]/g, "").trim();
  return {
    cleanText: cleanWithoutTag || (images.length > 0 ? "[图片]" : clean),
    images,
  };
}

/**
 * 解析微博群聊/私信中的引用回复（兼容移动端与网页端、单层与多层嵌套）
 *
 * 微博引用规律：
 * 1. 网页端常在引号内写原作者：「@原作者:原文内容」--- 回复内容
 * 2. 移动端常在引号外写被回复人：「原文内容」\n- - - ...\n@原作者 回复内容（或末尾 ...@原作者）
 * 3. 多层嵌套：「「「A的内容」--- @A B的内容」--- @B C的内容」--- @C 当前回复
 *    每一层回复开头的 @昵称 是「上一层」被引用消息的作者，而非本层作者！
 */
export function parseWeiboQuotes(text: string, senderName?: string): ParsedWeiboMessage {
  if (!text || typeof text !== "string") {
    return { mainText: "", quotes: [] };
  }

  const rawTrimmed = text.trim();

  // 兼容网页端无分隔线前置回复格式：回复 @昵称:「被引用内容」 实际回复
  const webReplyMatch = rawTrimmed.match(
    new RegExp(`^回复\\s*@?(${WEIBO_HANDLE_BODY})\\s*[:：]\\s*[「“]([\\s\\S]+?)[」”]\\s*([\\s\\S]+)$`)
  );
  if (webReplyMatch && !QUOTE_SEP_GLOBAL_RE.test(rawTrimmed)) {
    const { cleanText, images } = extractMediaFromQuoteText(webReplyMatch[2]);
    return {
      mainText: webReplyMatch[3].trim(),
      latestAuthor: senderName,
      quotes: [{ author: webReplyMatch[1].replace(/^@/, ""), text: cleanText, images }],
    };
  }

  if ((!rawTrimmed.includes("「") && !rawTrimmed.includes("“")) || !QUOTE_SEP_GLOBAL_RE.test(rawTrimmed)) {
    return { mainText: text, quotes: [] };
  }

  let current = rawTrimmed;
  const replyLayers: string[] = [];

  while (current.startsWith("「") || current.startsWith("“")) {
    const openCh = current[0];
    const closeCh = openCh === "「" ? "」" : "”";
    let depth = 0;
    let splitIndex = -1;
    let matchSepLength = 0;

    // 优先按配对括号深度切分，保证多层嵌套准确剥离最外层
    for (let i = 0; i < current.length; i++) {
      if (current[i] === openCh) {
        depth++;
      } else if (current[i] === closeCh) {
        depth--;
        if (depth === 0) {
          const sub = current.slice(i);
          const sepMatch = sub.match(QUOTE_SEP_LEADING_RE);
          if (sepMatch) {
            splitIndex = i;
            matchSepLength = sepMatch[0].length;
            break;
          }
        }
      }
    }

    // 兜底：若被引用的原文里自身带有未闭合的「/“，则按最后一个同类右引号+分隔线切分
    if (splitIndex === -1) {
      const fallbackRe = new RegExp(
        `${closeCh}\\s*[\\r\\n]*\\s*(?:[-—─_－]\\s*){3,}[\\r\\n]*\\s*`,
        "g"
      );
      let m: RegExpExecArray | null;
      let lastMatch: RegExpExecArray | null = null;
      while ((m = fallbackRe.exec(current)) !== null) {
        lastMatch = m;
      }
      if (lastMatch && lastMatch.index > 0) {
        splitIndex = lastMatch.index;
        matchSepLength = lastMatch[0].length;
      }
    }

    if (splitIndex !== -1) {
      const inner = current.slice(1, splitIndex).trim();
      const reply = current.slice(splitIndex + matchSepLength).trim();
      replyLayers.unshift(reply);
      current = inner;
    } else {
      break;
    }
  }

  if (replyLayers.length === 0) {
    return { mainText: text, quotes: [] };
  }

  // 从最内层（最早发言）到最外层（当前回复）的完整链条
  const chain = [current, ...replyLayers];
  const lastIdx = chain.length - 1;
  const authors: string[] = new Array(chain.length).fill("");
  const bodies: string[] = chain.map((s) => s.trim());

  // 1. 提取各被引用层内部自带的显式原作者（@昵称:内容）
  for (let i = 0; i < lastIdx; i++) {
    const explicit = bodies[i].match(EXPLICIT_QUOTE_AUTHOR_RE);
    if (explicit) {
      authors[i] = explicit[1].trim();
      bodies[i] = explicit[2].trim();
    }
  }

  // 2. 用每一层回复里的 @被回复人（头部或末尾）补全「上一层」引用的作者
  for (let i = 1; i <= lastIdx; i++) {
    const leading = bodies[i].match(LEADING_REPLY_MENTION_RE);
    if (leading) {
      const mention = leading[1].trim();
      const rest = leading[2].trim();
      if (!authors[i - 1]) {
        authors[i - 1] = mention;
        if (rest) {
          bodies[i] = rest;
        }
      } else if (authors[i - 1].toLowerCase() === mention.toLowerCase()) {
        // 与显式原作者一致时去掉重复的 @前缀，保持正文整洁
        if (rest) {
          bodies[i] = rest;
        }
      }
      continue;
    }

    // 兜底：若上一层仍缺少作者，尝试从回复末尾的 @昵称 识别（不删除正文中的 @）
    if (!authors[i - 1]) {
      const trailing = bodies[i].match(TRAILING_REPLY_MENTION_RE);
      if (trailing) {
        authors[i - 1] = trailing[1].trim();
      }
    }
  }

  // 3. 若最外层回复恰好以当前发送者自己名字+冒号开头，仅在明确匹配 senderName 时剥离
  let mainText = bodies[lastIdx];
  if (senderName && mainText) {
    const cleanSender = senderName.trim();
    if (cleanSender) {
      const escaped = cleanSender.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
      const selfPrefix = mainText.match(new RegExp(`^@?${escaped}\\s*[:：]\\s*([\\s\\S]+)$`));
      if (selfPrefix && selfPrefix[1].trim()) {
        mainText = selfPrefix[1].trim();
      }
    }
  }

  const parsedQuotes: WeiboQuoteItem[] = [];
  for (let i = 0; i < lastIdx; i++) {
    const { cleanText, images } = extractMediaFromQuoteText(bodies[i]);
    parsedQuotes.push({
      author: authors[i],
      text: cleanText,
      images,
    });
  }

  return {
    mainText: mainText || bodies[lastIdx] || "",
    latestAuthor: senderName || "",
    quotes: parsedQuotes,
  };
}

/** 格式化左侧会话列表中的最新消息预览，避免引用套娃破坏排版 */
export function formatChatPreview(preview: string): string {
  if (!preview) return "";
  const parsed = parseWeiboQuotes(preview);
  if (parsed.quotes.length > 0) {
    return `[引用] ${parsed.mainText}`;
  }
  return preview;
}
