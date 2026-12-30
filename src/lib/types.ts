// 与 Rust 后端对齐的类型定义
export interface WeiboEditVersion {
  text: string;
  captured_at: number;
}

export interface WeiboItem {
  id: string;
  text: string;
  user_name: string;
  /** 作者 uid（关注/取关操作用） */
  user_id: string;
  /** 是否已关注该作者 */
  following: boolean;
  avatar: string;
  created_at: string;
  reposts: number;
  comments: number;
  attitudes: number;
  pics: string[];
  /** 正文是否被截断（长文，可展开全文） */
  is_long?: boolean;
  retweeted_pics?: string[];
  /** 视频播放地址（有视频时） */
  video_url?: string;
  /** 视频封面图 */
  video_cover?: string;
  /** 转发的原微博 id（展开全文 / 定位原微博用） */
  retweeted_id?: string | null;
  retweeted_text: string | null;
  /** 转发的原微博正文是否被截断（长文，可展开全文） */
  retweeted_is_long?: boolean;
  retweeted_user: string | null;
  /** 转发的原微博作者 uid（点击进 TA 主页） */
  retweeted_user_id?: string | null;
  /** 转发的原微博视频播放地址 */
  retweeted_video_url?: string;
  /** 转发的原微博视频封面图 */
  retweeted_video_cover?: string;
  /** 是否来自本地防秒删快照兜底（原微博已删/仅自己可见） */
  deleted_snapshot?: boolean;
  /** 本地捕获的编辑历史版本 */
  edit_history?: WeiboEditVersion[];
}

/** 分页时间线（瀑布流） */
export interface TimelinePage {
  items: WeiboItem[];
  /** 下一页页码，空串表示没有更多了 */
  next_page: string;
}

export interface CommentItem {
  id: string;
  user_name: string;
  /** 评论者 uid（点击进 TA 主页） */
  user_id?: string;
  avatar: string;
  text: string;
  created_at: string;
  likes: number;
}

/** 用户主页资料（计数是「4825.4万」这类格式化字符串） */
export interface UserProfile {
  uid: string;
  screen_name: string;
  avatar: string;
  cover: string;
  description: string;
  verified_reason: string;
  statuses_count: string;
  followers_count: string;
  follow_count: string;
  following: boolean;
  followed_me: boolean;
}

/** 用户主页一页（profile 仅首页返回；items + since_id 翻页） */
export interface UserPage {
  profile?: UserProfile;
  items: WeiboItem[];
  since_id: string;
}

export interface HotSearchItem {
  word: string;
  note: string;
  num: number;
  label: string;
  rank: number;
}

export interface ChatItem {
  id: string;
  title: string;
  preview: string;
  unread: number;
  is_group: boolean;
  avatar: string;
  /** 最后一条消息时间 */
  updated_at?: string;
  /** 群主 uid（仅群聊） */
  owner_uid?: string | null;
  /** 群主昵称 */
  owner_name?: string | null;
  /** 群主 / 星标成员的单独未读气泡数 */
  owner_unread?: number;
  /** 已截获的撤回消息总数 */
  recalled_count?: number;
  /** 本地归档消息总数 */
  archived_count?: number;
  /** 群号 */
  group_no?: string | null;
  /** 群公告 / 简介 */
  summary?: string | null;
  /** 群成员人数 */
  member_count?: number | null;
  /** 群成员上限 */
  max_member?: number | null;
  /** 群管理员 uid 列表 */
  admin_uids?: string[];
  /** 建群时间戳（秒） */
  create_time?: number | null;
  /** 入群时间戳（秒） */
  join_time?: number | null;
  /** 群微博主页链接 */
  group_url?: string | null;
  /** 群消息提醒是否开启 */
  push_enabled?: boolean | null;
}

export interface UserBrief {
  uid: string;
  screen_name: string;
  avatar: string;
  description: string;
}

export interface ChatMedia {
  media_type: number;
  fid: string;
  url: string;
  preview_url: string;
  live_photo_video_url?: string;
  /** 文件附件：文件名（从 msg 的 file_name/object_title 提取） */
  file_name?: string;
  /** 文件字节数 */
  file_size?: number;
}

export interface ChatLink {
  short_url: string;
  long_url: string;
  title: string;
}

export type ChatSystemKind = "recall" | "join" | "upgrade" | "early_bird" | "notice";

export interface ChatMessage {
  id: string;
  sender: string;
  /** 发送者 uid（点击头像/昵称打开主页） */
  sender_id?: string;
  /** 发送者头像 */
  avatar: string;
  text: string;
  /** 群消息是秒级时间戳字符串，单聊是网页时间字符串 */
  created_at: string;
  is_self: boolean;
  /** 附加图片/实况/视频多媒体 */
  media?: ChatMedia[];
  /** 附加链接/微博分享卡 */
  links?: ChatLink[];
  /** 原始消息类型 */
  msg_type?: number | null;
  sub_type?: number | null;
  /** 群系统消息分类 */
  system_kind?: ChatSystemKind | null;
  /** true = 在线收到但后续被对方撤回（原文由本地归档保留） */
  recalled?: boolean;
  /** 检测到撤回的 unix 秒时间戳 */
  recalled_at?: number | null;
  /** true = 群主发言 */
  is_owner?: boolean;
  /** 若服务端携带原引用消息 id */
  reply_to_id?: string | null;
}

export interface ChatSearchRequest {
  chat_id: string;
  query?: string;
  sender?: string;
  date_from?: string;
  date_to?: string;
  only_owner?: boolean;
  only_recalled?: boolean;
  limit?: number;
}

export interface ArchiveStats {
  archived_chats: number;
  archived_messages: number;
  recalled_messages: number;
  archived_weibos: number;
  edited_weibos: number;
}

/** 一页会话消息（旧→新升序）+ 加载更早消息的游标 */
export interface ChatPage {
  messages: ChatMessage[];
  /** 历史翻页游标，空串表示没有更早的了 */
  next_cursor: string;
  has_more: boolean;
}

export interface Config {
  /** 唯一的 cookie 字段：登录时已合并 wap + pc 两域，全功能共用 */
  cookie: string;
  uid: string;
  agent_port: number;
  agent_enabled: boolean;
  agent_token: string;
  /** 是否开启后台防撤回静默巡检 */
  archive_monitor_enabled?: boolean;
  /** 后台巡检间隔秒数 */
  archive_monitor_interval_secs?: number;
  /** 是否开启「关注列表检查」（用户名旁标注名单命中） */
  watch_enabled?: boolean;
  /** 自动检测：false=悬停用户名时才检查 */
  watch_auto?: boolean;
  /** 关注名单（uid + 昵称） */
  watch_list?: { uid: string; name: string }[];
  /** 白名单 uid：跳过检查、不打标 */
  watch_whitelist?: string[];
  /** 单用户关注列表分页检查上限 */
  watch_max_pages?: number;
  /** 查成分信号源打分开关（111 人矩阵） */
  radar_enabled?: boolean;
  /** 打分敏感度：loose / standard / strict */
  radar_sensitivity?: string;
  /** 本地屏蔽名单：卡片折叠降噪 */
  block_list?: { uid: string; name: string }[];
}

/** 微博官方屏蔽名单条目 */
export interface FilteredUser {
  uid: string;
  name: string;
}

/** 关注列表检查：单个关注用户 */
export interface FollowingUser {
  uid: string;
  name: string;
  verified_reason?: string;
  description?: string;
}

/** 关注列表分页结果（weibo.com/ajax/friendships/friends） */
export interface FollowingPage {
  ok: boolean;
  users: FollowingUser[];
  message?: string | null;
  total?: number | null;
  next_cursor: string;
  has_filtered: boolean;
}

export interface AgentStatus {
  enabled: boolean;
  port: number;
  secured: boolean;
  health: string;
  rpc: string;
}

/** 识别并分类解析的链接目标（站内单条/用户/话题/外部） */
export type ResolvedLink =
  | { type: "WeiboStatus"; payload: { id: string } }
  | { type: "WeiboUser"; payload: { uid?: string; name?: string } }
  | { type: "WeiboTopic"; payload: { topic: string } }
  | { type: "External"; payload: { url: string } };

// ---------- 即刻（Jike）数据结构 ----------

export interface JikeAccount {
  user_id: string;
  username: string;
  screen_name: string;
  alias: string;
  avatar_url: string;
  /** 凭证来源："web"（App 内扫码登录）或 "jike-cli" */
  source?: string;
}

export interface JikeRepostTarget {
  id: string;
  content: string;
  user_name: string;
  user_id: string;
  pictures: string[];
  video_url?: string | null;
  video_cover?: string | null;
}

export interface JikePostItem {
  id: string;
  post_type: string;
  content: string;
  pictures: string[];
  video_url?: string | null;
  video_cover?: string | null;
  user_name: string;
  user_id: string;
  user_avatar: string;
  topic_name?: string | null;
  topic_id?: string | null;
  like_count: number;
  comment_count: number;
  repost_count: number;
  created_at: string;
  post_url: string;
  target?: JikeRepostTarget | null;
  /** 本地归档：原动态已删除，此为快照留底 */
  deleted_snapshot?: boolean;
}

export interface JikeFeedPage {
  items: JikePostItem[];
  load_more_key?: string | null;
}

export interface JikeReplyItem {
  id: string;
  content: string;
  created_at: string;
  user_id: string;
  user_name: string;
  reply_to_user_name?: string | null;
}

export interface JikeCommentItem {
  id: string;
  content: string;
  created_at: string;
  like_count: number;
  reply_count: number;
  liked: boolean;
  user_id: string;
  user_name: string;
  user_avatar: string;
  target_id: string;
  target_type: string;
  replies: JikeReplyItem[];
}

export interface JikeCommentsPage {
  comments: JikeCommentItem[];
  load_more_key?: string | null;
}

export interface JikeNotificationItem {
  id: string;
  action_type: string;
  content: string;
  created_at: string;
  user_name: string;
  user_avatar: string;
  reference_content?: string | null;
  target_id?: string | null;
  target_type?: string | null;
}

/** 即刻圈子（话题） */
export interface JikeTopic {
  id: string;
  content: string;
  brief_intro: string;
  subscribers_count: number;
  thumbnail_url: string;
  subscribed?: boolean;
  in_shortcuts?: boolean;
}

export interface JikeTopicSearchPage {
  topics: JikeTopic[];
  load_more_key?: string | null;
}

export interface JikeTopicPage {
  items: JikePostItem[];
  load_more_key?: string | null;
}

/** 微博与即刻统一混合流项 */
export type UnifiedFeedItem =
  | { kind: "weibo"; data: WeiboItem; sortTime: number }
  | { kind: "jike"; data: JikePostItem; sortTime: number };


