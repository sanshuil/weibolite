import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import {
  api,
  dayLabel,
  formatChatPreview,
  imgProxy,
  parseWeiboQuotes,
  prettyTime,
  weiboTime,
  type WeiboQuoteItem,
} from "../lib/api";
import { copyImageToClipboard, copyPlainText, showContextMenu } from "../lib/contextMenuBus";
import type { ChatItem, ChatMessage, ChatSystemKind, UserBrief } from "../lib/types";
import type { ContextMenuEntry } from "../components/ContextMenu";
import type { LightboxItem, LightboxState } from "../components/Lightbox";
import ChatInspector from "../components/ChatInspector";
import WeiboEmoji from "../components/WeiboEmoji";
import {
  IconArrowDown,
  IconBell,
  IconBellOff,
  IconCheck,
  IconClose,
  IconCopy,
  IconDownload,
  IconCrown,
  IconExternal,
  IconFilter,
  IconImage,
  IconPin,
  IconRefresh,
  IconSearch,
  IconSend,
  IconShield,
  IconSidebar,
  IconSparkles,
  IconStar,
  IconUndo,
  IconUser,
  IconUsers,
} from "../components/Icons";

const DEFAULT_AVATAR =
  "https://h5.sinaimg.cn/upload/108/1866/2022/11/02/default_avatar_male_180.png";

const SYSTEM_KIND_OPTIONS: { kind: ChatSystemKind; label: string; desc: string }[] = [
  { kind: "join", label: "入群 / 退群提示", desc: "加入、邀请、退出群聊通知" },
  { kind: "upgrade", label: "粉丝升级 / 等级", desc: "LV 升级、铁粉牌变化" },
  { kind: "early_bird", label: "早鸟 / 龙王 / 标识", desc: "打卡、签到、群称号提示" },
  { kind: "notice", label: "防诈骗 / 系统通知", desc: "资金安全提醒等群系统卡片" },
  { kind: "recall", label: "撤回空提示条", desc: "隐藏未抓到原文的撤回系统条（保留防撤回原文）" },
];

interface Props {
  onToast: (msg: string) => void;
  /** 把未读总数上报给导航栏徽标 */
  onUnreadChange?: (total: number) => void;
  /** 站内智能链接分发（微博详情 / 用户主页 / 话题 / 外链） */
  onOpenUrl?: (url: string) => void;
  /** 点击头像/昵称打开用户主页 */
  onOpenUser?: (uid: string) => void;
  onOpenUserByName?: (name: string) => void;
  /** 全局统一 Portal 图片灯箱 */
  onOpenLightbox?: (state: LightboxState) => void;
  reloadSeq?: number;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  currentUser?: UserBrief | null;
  chatListWidth?: number;
  onChatListWidthChange?: (width: number) => void;
  mutedSystemKinds?: ChatSystemKind[];
  onMutedSystemKindsChange?: (kinds: ChatSystemKind[]) => void;
  pinnedChatIds?: string[];
  onPinnedChatIdsChange?: (ids: string[]) => void;
  mutedChatIds?: string[];
  onMutedChatIdsChange?: (ids: string[]) => void;
  inspectorOpen?: boolean;
  onInspectorOpenChange?: (open: boolean) => void;
  dismissedBanners?: Record<string, string>;
  onDismissedBannersChange?: (map: Record<string, string>) => void;
}

interface ReadingBookmark {
  label: string;
  msgId?: string;
  scrollTop: number;
}

/** 精确比较微博超长数字消息 ID（避免 JS Number 精度截断） */
function compareMsgId(a: string, b: string): number {
  const sa = (a || "").trim();
  const sb = (b || "").trim();
  if (/^\d+$/.test(sa) && /^\d+$/.test(sb)) {
    if (sa.length !== sb.length) return sa.length - sb.length;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  return sa.localeCompare(sb);
}

/** 升序合并消息列表（保留已有防撤回原文，并同步最新 recalled / is_owner 状态） */
function mergeMessagesAsc(prev: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const map = new Map<string, ChatMessage>();
  for (const m of prev) {
    map.set(m.id, m);
  }
  for (const m of incoming) {
    const old = map.get(m.id);
    if (!old) {
      map.set(m.id, m);
    } else {
      map.set(m.id, {
        ...old,
        ...m,
        // 若本地已有实质内容而新消息变成撤回空壳，保留旧正文与媒体
        text: old.recalled && old.text ? old.text : m.text || old.text,
        media: m.media && m.media.length > 0 ? m.media : old.media,
        links: m.links && m.links.length > 0 ? m.links : old.links,
        recalled: Boolean(old.recalled || m.recalled),
        recalled_at: old.recalled_at ?? m.recalled_at ?? null,
        is_owner: Boolean(old.is_owner || m.is_owner),
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => compareMsgId(a.id, b.id));
}

/** 从单聊会话 id 中提取对方 uid */
function extractDirectUid(chat: ChatItem): string {
  if (chat.is_group) return "";
  const m = chat.id.match(/(\d{5,})/);
  return m ? m[1] : "";
}

/** 渲染带有 URL 链接的文本，遇到微博短链、weibo.com 等高亮并支持点击站内跳转 */
function ChatTextRenderer({
  text,
  onOpenUrl,
}: {
  text: string;
  onOpenUrl?: (url: string) => void;
}) {
  if (!text) return null;

  const urlRegex = /(https?:\/\/[^\s"'<>\]）】]+|t\.cn\/[A-Za-z0-9]+)/gi;
  const parts = text.split(urlRegex);

  return (
    <>
      {parts.map((part, i) => {
        if (!part) return null;
        if (i % 2 === 1) {
          const fullUrl = part.startsWith("http") ? part : `https://${part}`;
          const isWeibo = /t\.cn|weibo\.com|weibo\.cn/i.test(fullUrl);
          return (
            <span
              key={i}
              className={`chat-inline-link clickable ${isWeibo ? "weibo-link" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenUrl?.(fullUrl);
              }}
              title={isWeibo ? "在应用内打开微博链接" : `打开外链: ${fullUrl}`}
            >
              {isWeibo ? `🔗 ${part}` : part}
            </span>
          );
        }
        return <Fragment key={i}><WeiboEmoji text={part} /></Fragment>;
      })}
    </>
  );
}

/** 聊天气泡正文：支持移动端/网页端多层引用解析、点击引用跳转原消息、链接卡与防撤回徽标 */
function ChatBubbleContent({
  message,
  onPreviewImage,
  onContextMenuImage,
  onOpenUrl,
  onJumpToQuote,
  resolveQuoteAuthor,
  onToast,
}: {
  message: ChatMessage;
  onPreviewImage: (url: string, thumb?: string) => void;
  onContextMenuImage?: (e: React.MouseEvent, url: string, thumb?: string) => void;
  onOpenUrl?: (url: string) => void;
  onJumpToQuote?: (
    sourceMsg: ChatMessage,
    quote: WeiboQuoteItem,
    isDirectReplyLayer?: boolean
  ) => void;
  resolveQuoteAuthor?: (sourceMsg: ChatMessage, quote: WeiboQuoteItem) => string;
  onToast?: (msg: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const collapsedQuoteTextRef = useRef<HTMLDivElement | null>(null);

  const parsed = useMemo(
    () => parseWeiboQuotes(message.text, message.sender),
    [message.text, message.sender]
  );

  // 若引用中未带 @作者，尝试从当前已加载消息反查真实发言者昵称
  const resolvedQuotes = useMemo<WeiboQuoteItem[]>(() => {
    if (parsed.quotes.length === 0) return [];
    return parsed.quotes.map((q) => {
      if (q.author || !resolveQuoteAuthor) return q;
      const inferred = resolveQuoteAuthor(message, q);
      return inferred ? { ...q, author: inferred } : q;
    });
  }, [parsed.quotes, resolveQuoteAuthor, message]);

  const hasQuotes = resolvedQuotes.length > 0;
  const isMultiLayer = resolvedQuotes.length > 1;
  const hasMedia = Boolean(message.media && message.media.length > 0);
  const hasLinks = Boolean(message.links && message.links.length > 0);

  const isPlaceholderText =
    (hasMedia || hasLinks) &&
    /^\[(图片|视频|语音|动图|表情|文件|分享|分享微博|链接|图片消息)\]$/.test(
      parsed.mainText.trim()
    );
  const showText = parsed.mainText.trim().length > 0 && !isPlaceholderText;
  const lastQuote = hasQuotes ? resolvedQuotes[resolvedQuotes.length - 1] : null;

  // 实时检测折叠态下引用正文是否被 4 行截断，确保单层长引用也能展开全文
  useLayoutEffect(() => {
    if (!hasQuotes || expanded) return;
    const el = collapsedQuoteTextRef.current;
    if (!el) return;
    const measure = () => {
      const overflow = el.scrollHeight > el.clientHeight + 2;
      setIsTruncated(overflow);
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [hasQuotes, expanded, lastQuote?.text]);

  const canExpand = isMultiLayer || isTruncated;

  const dedupedLinks = useMemo(() => {
    if (!message.links || message.links.length === 0) return [];
    const seen = new Set<string>();
    return message.links.filter((l) => {
      const k = l.long_url || l.short_url;
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [message.links]);

  const recalledTimeStr = message.recalled_at
    ? prettyTime(String(message.recalled_at))
    : "";

  return (
    <div
      className={`msg-bubble ${hasQuotes ? "has-quote" : ""} ${
        hasMedia ? "has-media" : ""
      } ${message.recalled ? "is-recalled" : ""}`}
    >
      {message.recalled && (
        <div
          className="msg-recalled-banner"
          title={
            recalledTimeStr
              ? `对方于 ${recalledTimeStr} 撤回了此消息，本地归档已完整保留`
              : "对方已撤回此消息，本地归档已完整保留"
          }
        >
          <IconShield size={11} />
          <span>已撤回 · 本地已防撤回保留</span>
        </div>
      )}

      {hasQuotes && lastQuote && (
        <div className={`msg-quote-box ${expanded ? "expanded" : ""}`}>
          {expanded ? (
            isMultiLayer ? (
              <div className="quote-chain-expanded">
                <div className="quote-header">
                  <span className="quote-header-title">
                    引用上下文 · 共 {resolvedQuotes.length} 层
                  </span>
                  <div className="quote-actions">
                    <button
                      type="button"
                      className="quote-action-btn toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpanded(false);
                      }}
                    >
                      收起 ▴
                    </button>
                  </div>
                </div>
                {resolvedQuotes.map((q, idx) => (
                  <div key={idx} className="quote-tier-item">
                    <div className="quote-tier-meta">
                      <div className="quote-title-line">
                        <span className="quote-tier-index">#{idx + 1}</span>
                        <span className="quote-author">{q.author || "引用消息"}</span>
                      </div>
                      <button
                        type="button"
                        className="quote-action-btn jump"
                        onClick={(e) => {
                          e.stopPropagation();
                          onJumpToQuote?.(message, q, idx === resolvedQuotes.length - 1);
                        }}
                        title="跳转至该层原消息（跳过去后可一键返回）"
                      >
                        定位 ↗
                      </button>
                    </div>
                    <div className="quote-text">
                      <ChatTextRenderer text={q.text} onOpenUrl={onOpenUrl} />
                    </div>
                    {q.images && q.images.length > 0 && (
                      <div className="quote-images">
                        {q.images.map((img, i) => (
                          <img
                            key={i}
                            src={imgProxy(img)}
                            alt="引用图片"
                            className="quote-pic clickable"
                            loading="lazy"
                            decoding="async"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPreviewImage(img);
                            }}
                            onContextMenu={(e) => onContextMenuImage?.(e, img)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  className="quote-expand-footer-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpanded(false);
                  }}
                >
                  收起引用链 ▴
                </button>
              </div>
            ) : (
              <div className="quote-single-expanded">
                <div className="quote-header">
                  <div className="quote-title-line">
                    <span className="quote-icon">↳</span>
                    <span className="quote-author">{lastQuote.author || "引用消息"}</span>
                  </div>
                  <div className="quote-actions">
                    <button
                      type="button"
                      className="quote-action-btn jump"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToQuote?.(message, lastQuote, true);
                      }}
                      title="跳转至原消息（跳过去后可一键返回）"
                    >
                      定位原消息 ↗
                    </button>
                    <button
                      type="button"
                      className="quote-action-btn toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpanded(false);
                      }}
                    >
                      收起 ▴
                    </button>
                  </div>
                </div>
                <div className="quote-text">
                  <ChatTextRenderer text={lastQuote.text} onOpenUrl={onOpenUrl} />
                </div>
                {lastQuote.images && lastQuote.images.length > 0 && (
                  <div className="quote-images">
                    {lastQuote.images.map((img, i) => (
                      <img
                        key={i}
                        src={imgProxy(img)}
                        alt="引用图片"
                        className="quote-pic clickable"
                        loading="lazy"
                        decoding="async"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPreviewImage(img);
                        }}
                        onContextMenu={(e) => onContextMenuImage?.(e, img)}
                      />
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="quote-expand-footer-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpanded(false);
                  }}
                >
                  收起引用 ▴
                </button>
              </div>
            )
          ) : (
            <div
              className="quote-collapsed-body"
              onClick={(e) => {
                if (window.getSelection()?.toString().trim()) return;
                e.stopPropagation();
                if (canExpand) {
                  setExpanded(true);
                } else {
                  onJumpToQuote?.(message, lastQuote, true);
                }
              }}
              title={
                canExpand
                  ? "点击展开引用全文；点击右侧「定位原消息」可跳转至原消息"
                  : "点击跳转至原消息（跳过去后可一键返回）"
              }
            >
              <div className="quote-header">
                <div className="quote-title-line">
                  <span className="quote-icon">↳</span>
                  <span className="quote-author">{lastQuote.author || "引用消息"}</span>
                </div>
                <div className="quote-actions">
                  <button
                    type="button"
                    className="quote-action-btn jump"
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToQuote?.(message, lastQuote, true);
                    }}
                    title="跳转至原消息（跳过去后可一键返回）"
                  >
                    定位原消息 ↗
                  </button>
                  {canExpand && (
                    <button
                      type="button"
                      className="quote-action-btn toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpanded(true);
                      }}
                    >
                      {isMultiLayer ? `共 ${resolvedQuotes.length} 层 ▾` : "展开全文 ▾"}
                    </button>
                  )}
                </div>
              </div>
              <div ref={collapsedQuoteTextRef} className="quote-text">
                <ChatTextRenderer text={lastQuote.text} onOpenUrl={onOpenUrl} />
              </div>
              {isTruncated && (
                <button
                  type="button"
                  className="quote-expand-footer-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpanded(true);
                  }}
                >
                  {isMultiLayer
                    ? `展开引用全文与全部 ${resolvedQuotes.length} 层 ▾`
                    : "展开引用全文 ▾"}
                </button>
              )}
              {lastQuote.images && lastQuote.images.length > 0 && (
                <div className="quote-images">
                  {lastQuote.images.map((img, i) => (
                    <img
                      key={i}
                      src={imgProxy(img)}
                      alt="引用图片"
                      className="quote-pic clickable"
                      loading="lazy"
                      decoding="async"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPreviewImage(img);
                      }}
                      onContextMenu={(e) => onContextMenuImage?.(e, img)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {showText && (
        <p className="msg-content">
          <ChatTextRenderer text={parsed.mainText} onOpenUrl={onOpenUrl} />
        </p>
      )}

      {dedupedLinks.length > 0 && (
        <div className="chat-links-list">
          {dedupedLinks.map((link, idx) => (
            <div
              key={idx}
              className="chat-link-card clickable"
              onClick={(e) => {
                e.stopPropagation();
                onOpenUrl?.(link.long_url || link.short_url);
              }}
              title={link.long_url || link.short_url}
            >
              <span className="chat-link-icon">
                <IconExternal size={13} />
              </span>
              <span className="chat-link-title">{link.title || link.short_url}</span>
            </div>
          ))}
        </div>
      )}

      {hasMedia && (
        <div className="chat-media-list">
          {message.media!.map((m, idx) => {
            const isLive = Boolean(m.live_photo_video_url);
            const isVideo =
              m.media_type === 3 ||
              (!isLive && (m.url.endsWith(".mov") || m.url.endsWith(".mp4")));
            const isFile = Boolean(m.file_name) || m.media_type === 4 || m.media_type === 5 || (m.media_type === 0 && Boolean(m.fid));
            const downloadName = m.file_name || "";
            const downloadUrl = m.url || m.preview_url;

            // 通用 hover 下载按钮：任何媒体（图/视频/实况/文件）都能一键存到 ~/Downloads
            const dlOverlay = (
              <button
                type="button"
                className="media-dl-btn"
                title="点击下载到 ~/Downloads · Shift+点击选择位置"
                onClick={async (e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  onToast?.("正在下载，完成后会在 Finder 中定位…");
                  try {
                    const path = await api.downloadChatFile(downloadUrl, downloadName, e.shiftKey);
                    if (path) onToast?.(`✅ 已下载：${path.split("/").pop()}`);
                    else onToast?.("已取消下载");
                  } catch (err) {
                    onToast?.(`下载失败：${err}`);
                  }
                }}
              >
                <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden>
                  <path d="M8 1a.75.75 0 0 1 .75.75v6.5l2.05-2.05a.75.75 0 1 1 1.06 1.06l-3.3 3.3a.75.75 0 0 1-1.06 0l-3.3-3.3a.75.75 0 1 1 1.06-1.06L7.25 8.25v-6.5A.75.75 0 0 1 8 1ZM2 12.75A.75.75 0 0 1 2.75 12h10.5a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1-.75-.75Z"/>
                </svg>
              </button>
            );

            // 📎 文件附件卡片：显示文件名/大小 + 一键下载到 ~/Downloads
            if (isFile && !isVideo && !isLive) {
              const nm = m.file_name || `附件 ${m.fid}`;
              const ext = nm.includes(".") ? nm.split(".").pop()!.toUpperCase() : "FILE";
              const sz = m.file_size
                ? m.file_size > 1048576
                  ? `${(m.file_size / 1048576).toFixed(1)} MB`
                  : `${Math.max(1, Math.round(m.file_size / 1024))} KB`
                : "";
              return (
                <div key={idx} className="chat-media-item file">
                  <button
                    className="file-card"
                    title={`下载 ${nm}`}
                    onClick={async (e) => {
                      onToast?.("正在下载，完成后会在 Finder 中定位…");
                      try {
                        const path = await api.downloadChatFile(m.url, nm, e.shiftKey);
                        if (path) onToast?.(`✅ 已下载：${path.split("/").pop()}`);
                        else onToast?.("已取消下载");
                      } catch (err) { onToast?.(`下载失败：${err}`); }
                    }}
                  >
                    <span className="file-ext">{ext.slice(0, 4)}</span>
                    <span className="file-meta">
                      <b>{nm}</b>
                      <i>{sz || "点击下载"}</i>
                    </span>
                    <span className="file-dl">↓</span>
                  </button>
                </div>
              );
            }

            if (isVideo) {
              return (
                <div key={idx} className="chat-media-item video has-dl">
                  {dlOverlay}
                  <video
                    controls
                    playsInline
                    preload="none"
                    src={imgProxy(m.url)}
                    poster={m.preview_url ? imgProxy(m.preview_url) : undefined}
                    className="chat-video"
                  />
                </div>
              );
            }

            if (isLive && m.live_photo_video_url) {
              return (
                <div key={idx} className="chat-media-item live-photo has-dl">
                  {dlOverlay}
                  <span className="live-badge">LIVE</span>
                  <video
                    controls
                    playsInline
                    loop
                    muted
                    preload="none"
                    poster={imgProxy(m.preview_url || m.url)}
                    src={imgProxy(m.live_photo_video_url)}
                    className="chat-live-video"
                  />
                </div>
              );
            }

            const fullUrl = m.url || m.preview_url;
            const thumbUrl =
              m.preview_url && m.preview_url !== fullUrl ? m.preview_url : undefined;
            return (
              <div key={idx} className="chat-media-item pic has-dl">
                {dlOverlay}
                <img
                  src={imgProxy(m.preview_url || m.url)}
                  alt="图片"
                  className="chat-pic clickable"
                  loading="lazy"
                  decoding="async"
                  onClick={() => onPreviewImage(fullUrl, thumbUrl)}
                  onContextMenu={(e) => onContextMenuImage?.(e, fullUrl, thumbUrl)}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function Chats({
  onToast,
  onUnreadChange,
  onOpenUrl,
  onOpenUser,
  onOpenUserByName,
  onOpenLightbox,
  reloadSeq = 0,
  sidebarCollapsed,
  onToggleSidebar,
  currentUser = null,
  chatListWidth = 276,
  onChatListWidthChange,
  mutedSystemKinds = ["join", "upgrade", "early_bird", "notice"],
  onMutedSystemKindsChange,
  pinnedChatIds = [],
  onPinnedChatIdsChange,
  mutedChatIds = [],
  onMutedChatIdsChange,
  inspectorOpen = true,
  onInspectorOpenChange,
  dismissedBanners = {},
  onDismissedBannersChange,
}: Props) {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 左侧列表筛选
  const [filter, setFilter] = useState<"all" | "group" | "direct" | "unread">("all");
  const [search, setSearch] = useState("");
  const [listWidth, setListWidth] = useState(chatListWidth);
  const [resizing, setResizing] = useState(false);

  // 当前会话与消息流
  const [activeChat, setActiveChat] = useState<ChatItem | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMsg, setLoadingMsg] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [msgInput, setMsgInput] = useState("");
  const msgInputRef = useRef<HTMLTextAreaElement>(null);
  // 输入框随内容增高（1~8 行），发送/切换会话后自动回落
  useLayoutEffect(() => {
    const el = msgInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 180)}px`;
  }, [msgInput]);
  const [sending, setSending] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Pro 增强状态：群主/星标筛选、系统消息屏蔽 Popover、多维搜索面板、阅读书签栈、跳转高亮
  const [onlyOwnerView, setOnlyOwnerView] = useState(false);
  const [onlyRecalledView, setOnlyRecalledView] = useState(false);
  const [watchedUids, setWatchedUids] = useState<string[]>([]);
  const [showFilterPopover, setShowFilterPopover] = useState(false);
  const [filterPopoverPos, setFilterPopoverPos] = useState<{ top: number; right: number } | null>(
    null
  );
  const filterBtnRef = useRef<HTMLButtonElement>(null);

  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [msgSearchQuery, setMsgSearchQuery] = useState("");
  const [msgSearchSender, setMsgSearchSender] = useState("");
  const [msgSearchFrom, setMsgSearchFrom] = useState("");
  const [msgSearchTo, setMsgSearchTo] = useState("");
  const [msgSearchOnlyOwner, setMsgSearchOnlyOwner] = useState(false);
  const [msgSearchOnlyRecalled, setMsgSearchOnlyRecalled] = useState(false);
  const [msgSearchResults, setMsgSearchResults] = useState<ChatMessage[]>([]);
  const [searchingArchive, setSearchingArchive] = useState(false);

  // 阅读位置书签栈（用于：引用双向跳转 + 爬楼查看最新消息后一键返回继续阅读）
  const [jumpStack, setJumpStack] = useState<ReadingBookmark[]>([]);
  const [highlightMsgId, setHighlightMsgId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const msgSearchInputRef = useRef<HTMLInputElement>(null);
  const cursorRef = useRef("");
  const chatRef = useRef<ChatItem | null>(null);
  const reqSeqRef = useRef(0);
  const lightboxSeqRef = useRef(0);
  const stickBottomRef = useRef(true);
  const listWidthRef = useRef(listWidth);
  const highlightTimerRef = useRef<number | null>(null);
  listWidthRef.current = listWidth;

  useEffect(() => {
    setListWidth(chatListWidth);
  }, [chatListWidth]);

  // 点击外部或按 Esc / 缩放窗口关闭系统消息过滤 Popover
  useEffect(() => {
    if (!showFilterPopover) return;
    const close = () => setShowFilterPopover(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowFilterPopover(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [showFilterPopover]);

  const toggleFilterPopover = useCallback(() => {
    setShowFilterPopover((prev) => {
      if (prev) return false;
      const rect = filterBtnRef.current?.getBoundingClientRect();
      if (rect) {
        setFilterPopoverPos({
          top: Math.round(rect.bottom + 8),
          right: Math.max(12, Math.round(window.innerWidth - rect.right)),
        });
      }
      return true;
    });
  }, []);

  const flashHighlight = useCallback((msgId: string) => {
    setHighlightMsgId(msgId);
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightMsgId((cur) => (cur === msgId ? null : cur));
    }, 2000);
  }, []);

  /** 获取当前视口中靠近顶部的第一条可见消息 ID（作为阅读位置锚点） */
  const captureCurrentReadingBookmark = useCallback((label: string): ReadingBookmark => {
    const el = scrollRef.current;
    if (!el) return { label, scrollTop: 0 };
    const topEdge = el.getBoundingClientRect().top + 24;
    const nodes = el.querySelectorAll<HTMLElement>("[data-msg-id]");
    let anchorId: string | undefined;
    for (const n of nodes) {
      const rect = n.getBoundingClientRect();
      if (rect.bottom >= topEdge) {
        anchorId = n.dataset.msgId;
        break;
      }
    }
    return {
      label,
      msgId: anchorId,
      scrollTop: el.scrollTop,
    };
  }, []);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    stickBottomRef.current = true;
    setShowScrollBottom(false);
  }, []);

  /** 爬楼时点击「↓ 最新消息」：先压入当前阅读书签，滚到底部后可一键返回继续阅读 */
  const jumpToLatestWithBookmark = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distFromBottom > 260) {
        const bm = captureCurrentReadingBookmark("回到刚才阅读位置");
        setJumpStack((prev) => [...prev.slice(-9), bm]);
      }
    }
    scrollToBottom(true);
  }, [captureCurrentReadingBookmark, scrollToBottom]);

  /** 滚动并高亮指定 msgId；若该消息不在当前渲染列表中，自动从本地归档补齐上下文 */
  const jumpToMessageId = useCallback(
    async (targetId: string, pushBookmark?: ReadingBookmark) => {
      const c = chatRef.current;
      if (!c || !targetId) return;

      const tryScrollDom = () => {
        const el = scrollRef.current;
        if (!el) return false;
        const node = el.querySelector<HTMLElement>(
          `[data-msg-id="${CSS.escape(targetId)}"]`
        );
        if (!node) return false;
        stickBottomRef.current = false;
        node.scrollIntoView({ behavior: "smooth", block: "center" });
        flashHighlight(targetId);
        return true;
      };

      if (pushBookmark) {
        setJumpStack((prev) => [...prev.slice(-9), pushBookmark]);
      }

      if (tryScrollDom()) return;

      // 从本地归档拉取该历史消息周围的上下文合入当前列表
      try {
        const ctx = await api.getChatContextAround(c.id, targetId, 18, 25);
        if (chatRef.current?.id !== c.id) return;
        if (ctx.length === 0) {
          onToast("这条消息暂未归档，向上加载更早历史后即可定位～");
          if (pushBookmark) {
            setJumpStack((prev) => prev.slice(0, -1));
          }
          return;
        }
        // 临时关闭只看群主/只看撤回避免目标消息被筛选隐藏
        const target = ctx.find((m) => m.id === targetId);
        if (target && onlyOwnerView && !target.is_owner && !watchedUids.includes(target.sender_id || "")) {
          setOnlyOwnerView(false);
        }
        if (target && onlyRecalledView && !target.recalled) {
          setOnlyRecalledView(false);
        }
        setMessages((prev) => mergeMessagesAsc(prev, ctx));
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            tryScrollDom();
          });
        });
      } catch (e) {
        onToast(`定位消息失败：${e}`);
      }
    },
    [flashHighlight, onToast, onlyOwnerView, onlyRecalledView, watchedUids]
  );

  /** 一键返回上一个阅读/引用位置 */
  const returnToPreviousBookmark = useCallback(() => {
    setJumpStack((prev) => {
      if (prev.length === 0) return prev;
      const top = prev[prev.length - 1];
      const rest = prev.slice(0, -1);
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (!el) return;
        if (top.msgId) {
          const node = el.querySelector<HTMLElement>(
            `[data-msg-id="${CSS.escape(top.msgId)}"]`
          );
          if (node) {
            stickBottomRef.current = false;
            node.scrollIntoView({ behavior: "smooth", block: "center" });
            flashHighlight(top.msgId);
            return;
          }
        }
        stickBottomRef.current = false;
        el.scrollTo({ top: top.scrollTop, behavior: "smooth" });
      });
      return rest;
    });
  }, [flashHighlight]);

  /** 反查未标明 @作者 的引用对应的原发言者昵称（只从当前已加载的更早消息中查 mainText） */
  const resolveQuoteAuthor = useCallback(
    (sourceMsg: ChatMessage, quote: WeiboQuoteItem): string => {
      if (quote.author) return quote.author;
      const snippetClean = (quote.text || "")
        .replace(/\s+/g, "")
        .slice(0, 28)
        .toLowerCase();
      if (snippetClean.length < 2) return "";

      const srcIdx = messages.findIndex((m) => m.id === sourceMsg.id);
      const searchEnd = srcIdx >= 0 ? srcIdx : messages.length;

      for (let i = searchEnd - 1; i >= 0; i--) {
        const cand = messages[i];
        if (cand.system_kind || !cand.sender) continue;
        const rawNorm = (cand.text || "").replace(/\s+/g, "").toLowerCase();
        const maybeHit =
          rawNorm.includes(snippetClean) ||
          (snippetClean.length >= 10 && rawNorm.includes(snippetClean.slice(0, 14)));
        if (!maybeHit) continue;

        const candMain =
          cand.text && (cand.text.includes("「") || cand.text.includes("“"))
            ? parseWeiboQuotes(cand.text, cand.sender).mainText
            : cand.text || "";
        const mainNorm = candMain.replace(/\s+/g, "").toLowerCase();
        if (
          mainNorm === snippetClean ||
          (snippetClean.length >= 4 && mainNorm.includes(snippetClean)) ||
          (snippetClean.length >= 10 && mainNorm.includes(snippetClean.slice(0, 14)))
        ) {
          return cand.sender;
        }
      }
      return "";
    },
    [messages]
  );

  /** 点击引用块：先查服务端 reply_to_id，再在当前列表与本地归档中反查原消息并跳转 */
  const handleJumpToQuote = useCallback(
    async (
      sourceMsg: ChatMessage,
      quote: WeiboQuoteItem,
      isDirectReplyLayer = true
    ) => {
      const c = chatRef.current;
      if (!c) return;
      const bookmark: ReadingBookmark = {
        label: "返回引用出处",
        msgId: sourceMsg.id,
        scrollTop: scrollRef.current?.scrollTop ?? 0,
      };

      // 1. 仅直接回复层优先用接口自带的 reply_to_id
      if (isDirectReplyLayer && sourceMsg.reply_to_id) {
        await jumpToMessageId(sourceMsg.reply_to_id, bookmark);
        return;
      }

      // 2. 在当前内存消息里往前匹配：优先匹配原消息自身的 mainText，避免误跳到另一条引用了同句话的消息
      const authorClean = (quote.author || "").replace(/^@/, "").trim().toLowerCase();
      const snippetClean = (quote.text || "")
        .replace(/\s+/g, "")
        .slice(0, 28)
        .toLowerCase();

      const srcIdx = messages.findIndex((m) => m.id === sourceMsg.id);
      const searchEnd = srcIdx >= 0 ? srcIdx : messages.length;
      let matchedId: string | null = null;
      let fallbackMainId: string | null = null;
      let fallbackRawId: string | null = null;

      for (let i = searchEnd - 1; i >= 0; i--) {
        const cand = messages[i];
        if (cand.system_kind) continue;
        const rawNorm = (cand.text || "").replace(/\s+/g, "").toLowerCase();
        const rawHit =
          !snippetClean ||
          rawNorm.includes(snippetClean) ||
          (snippetClean.length >= 8 && rawNorm.includes(snippetClean.slice(0, 12)));
        if (!rawHit) continue;

        const candMain =
          cand.text && (cand.text.includes("「") || cand.text.includes("“"))
            ? parseWeiboQuotes(cand.text, cand.sender).mainText
            : cand.text || "";
        const mainNorm = candMain.replace(/\s+/g, "").toLowerCase();
        const mainHit =
          !snippetClean ||
          mainNorm === snippetClean ||
          mainNorm.includes(snippetClean) ||
          (snippetClean.length >= 8 && mainNorm.includes(snippetClean.slice(0, 12)));

        const authorHit =
          !authorClean ||
          cand.sender.toLowerCase() === authorClean ||
          cand.sender.toLowerCase().includes(authorClean);

        if (mainHit && authorHit) {
          matchedId = cand.id;
          break;
        }
        if (mainHit && !fallbackMainId && snippetClean.length >= 4) {
          fallbackMainId = cand.id;
        }
        if (authorHit && !fallbackRawId && snippetClean.length >= 6) {
          fallbackRawId = cand.id;
        }
      }

      let targetId = matchedId || fallbackMainId || fallbackRawId;

      // 3. 内存未命中则查本地全量归档
      if (!targetId) {
        try {
          targetId = await api.findQuotedMessage(
            c.id,
            sourceMsg.id,
            quote.author || "",
            quote.text || ""
          );
        } catch {
          targetId = null;
        }
      }

      if (targetId) {
        await jumpToMessageId(targetId, bookmark);
      } else {
        onToast("暂未在已归档记录中找到该引用原消息，可向上翻加载更早历史～");
      }
    },
    [jumpToMessageId, messages, onToast]
  );

  /** 汇总当前会话里所有可预览图片（携带发送者·时间与「定位原消息」动作） */
  const chatGallery = useMemo<LightboxItem[]>(() => {
    const items: LightboxItem[] = [];
    const seen = new Set<string>();
    for (const m of messages) {
      const senderLabel = m.is_self
        ? currentUser?.screen_name || m.sender || "我"
        : m.sender || activeChat?.title || "";
      const caption = [senderLabel, prettyTime(m.created_at)].filter(Boolean).join(" · ");
      const msgId = m.id;
      const jumpAction = {
        label: "定位原消息",
        onClick: () => {
          void jumpToMessageId(msgId);
        },
      };

      if (m.media) {
        for (const md of m.media) {
          const isLive = Boolean(md.live_photo_video_url);
          const isVideo =
            md.media_type === 3 ||
            (!isLive && (md.url.endsWith(".mov") || md.url.endsWith(".mp4")));
          const isFile =
            Boolean(md.file_name) ||
            md.media_type === 4 ||
            md.media_type === 5 ||
            (md.media_type === 0 && Boolean(md.fid));
          if (isLive || isVideo || isFile) continue;
          const src = md.url || md.preview_url;
          if (!src || seen.has(src)) continue;
          seen.add(src);
          items.push({
            src,
            thumb: md.preview_url && md.preview_url !== src ? md.preview_url : undefined,
            rawUrl: src,
            caption: caption || undefined,
            action: jumpAction,
          });
        }
      }
      const parsed = parseWeiboQuotes(m.text, m.sender);
      for (const q of parsed.quotes) {
        if (q.images) {
          for (const img of q.images) {
            if (!img || seen.has(img)) continue;
            seen.add(img);
            items.push({
              src: img,
              rawUrl: img,
              caption: caption || undefined,
              action: jumpAction,
            });
          }
        }
      }
    }
    return items;
  }, [messages, currentUser?.screen_name, activeChat?.title, jumpToMessageId]);

  const handlePreviewImage = useCallback(
    (url: string, thumb?: string) => {
      if (!onOpenLightbox || !url) return;
      const idx = chatGallery.findIndex((it) => it.src === url || it.thumb === url);
      const seq = ++lightboxSeqRef.current;
      const sessionId = `chat:${activeChat?.id || ""}:${seq}`;
      if (idx >= 0) {
        onOpenLightbox({ items: chatGallery, index: idx, loop: false, sessionId });
      } else {
        onOpenLightbox({
          items: [{ src: url, thumb, rawUrl: url }],
          index: 0,
          loop: false,
          sessionId,
        });
      }
    },
    [chatGallery, onOpenLightbox, activeChat?.id]
  );

  const handleChatImageContextMenu = useCallback(
    (e: React.MouseEvent, url: string, thumb?: string) => {
      if (!url) return;
      showContextMenu(e, [
        {
          label: "下载到 Downloads",
          icon: <IconDownload size={13} />,
          onSelect: async () => {
            onToast("正在下载，完成后会在 Finder 中定位…");
            try {
              const path = await api.downloadChatFile(url, "", false);
              if (path) onToast(`✅ 已下载：${path.split("/").pop()}`);
            } catch (err) { onToast(`下载失败：${err}`); }
          },
        },
        {
          label: "选择位置下载…",
          icon: <IconDownload size={13} />,
          onSelect: async () => {
            try {
              const path = await api.downloadChatFile(url, "", true);
              if (path) onToast(`✅ 已保存：${path.split("/").pop()}`);
            } catch (err) { onToast(`下载失败：${err}`); }
          },
        },
        {
          label: "复制图片",
          icon: <IconImage size={13} />,
          onSelect: () => {
            void copyImageToClipboard(url, onToast, thumb || null);
          },
        },
        {
          label: "查看大图",
          icon: <IconImage size={13} />,
          disabled: !onOpenLightbox,
          onSelect: () => handlePreviewImage(url, thumb),
        },
        { type: "separator" },
        {
          label: "复制图片链接",
          icon: <IconCopy size={13} />,
          onSelect: async () => {
            const ok = await copyPlainText(url);
            onToast(ok ? "已复制图片链接 📋" : "复制失败");
          },
        },
        {
          label: "在浏览器中打开原图",
          icon: <IconExternal size={13} />,
          onSelect: () => {
            api.openExternal(url).catch((err) => onToast(`打开失败：${err}`));
          },
        },
      ]);
    },
    [handlePreviewImage, onOpenLightbox, onToast]
  );

  const handleOpenSender = useCallback(
    (m: ChatMessage) => {
      if (m.sender_id && /^\d+$/.test(m.sender_id)) {
        onOpenUser?.(m.sender_id);
      } else if (m.sender) {
        onOpenUserByName?.(m.sender);
      }
    },
    [onOpenUser, onOpenUserByName]
  );

  const toggleWatchUser = useCallback(
    async (uid: string, name: string) => {
      const c = chatRef.current;
      if (!c || !uid) return;
      try {
        const next = await api.toggleWatchedMember(c.id, uid);
        setWatchedUids(next);
        const nowWatched = next.includes(uid);
        onToast(
          nowWatched
            ? `已特别关注 @${name}，TA 发言会亮单独未读气泡喵～`
            : `已取消特别关注 @${name}`
        );
      } catch (e) {
        onToast(`操作失败：${e}`);
      }
    },
    [onToast]
  );

  const handleMessageContextMenu = useCallback(
    (e: React.MouseEvent, m: ChatMessage) => {
      if (window.getSelection()?.toString().trim()) return;
      const parsed = parseWeiboQuotes(m.text, m.sender);
      const copyText = parsed.mainText || m.text;
      const items: ContextMenuEntry[] = [
        {
          label: "复制消息内容",
          icon: <IconCopy size={13} />,
          disabled: !copyText,
          onSelect: async () => {
            const ok = await copyPlainText(copyText);
            onToast(ok ? "已复制消息" : "复制失败");
          },
        },
      ];

      if (parsed.quotes.length > 0) {
        const fullQuoteText = parsed.quotes
          .map((q) => (q.author ? `@${q.author}: ${q.text}` : q.text))
          .join("\n---\n");
        items.push({
          label: parsed.quotes.length > 1 ? "复制全部引用内容" : "复制引用全文",
          icon: <IconCopy size={13} />,
          disabled: !fullQuoteText,
          onSelect: async () => {
            const ok = await copyPlainText(fullQuoteText);
            onToast(ok ? "已复制引用全文" : "复制失败");
          },
        });
      }

      if (!m.is_self && m.sender) {
        items.push({
          label: `查看 @${m.sender} 的微博主页`,
          icon: <IconUser size={13} />,
          onSelect: () => handleOpenSender(m),
        });
      }

      if (activeChat?.is_group && !m.is_self && m.sender_id && !m.is_owner) {
        const isWatched = watchedUids.includes(m.sender_id);
        items.push({ type: "separator" });
        items.push({
          label: isWatched ? `取消特别关注 @${m.sender}` : `特别关注 @${m.sender}（单独未读气泡）`,
          icon: <IconStar size={13} filled={isWatched} />,
          onSelect: () => toggleWatchUser(m.sender_id!, m.sender || m.sender_id!),
        });
      }

      showContextMenu(e, items);
    },
    [activeChat, handleOpenSender, onToast, toggleWatchUser, watchedUids]
  );

  const loadChats = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const list = await api.getChats();
        // 当前正打开的会话不再反复闪未读角标
        const curId = chatRef.current?.id;
        const adjusted = list.map((x) =>
          curId && x.id === curId ? { ...x, unread: 0, owner_unread: 0 } : x
        );
        setChats(adjusted);
        // 同步更新当前打开会话的元信息（群公告/成员数/归档数）
        if (curId) {
          const fresh = adjusted.find((x) => x.id === curId);
          if (fresh) {
            setActiveChat(fresh);
            chatRef.current = fresh;
          }
        }
        if (!chatRef.current && adjusted.length > 0) {
          // 首次打开优先选中第一个置顶会话或最新会话
          const pinnedFirst =
            pinnedChatIds.length > 0
              ? adjusted.find((x) => x.id === pinnedChatIds[0])
              : undefined;
          selectChat(pinnedFirst || adjusted[0]);
        }
      } catch (e) {
        if (!silent) setError(String(e));
      } finally {
        if (!silent) setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onUnreadChange]
  );

  async function fetchPage(chatId: string, cursor?: string) {
    return api.getChatMessages(chatId, cursor);
  }

  async function selectChat(c: ChatItem) {
    const isSwitching = chatRef.current?.id !== c.id;
    const reqId = ++reqSeqRef.current;
    setActiveChat(c);
    chatRef.current = c;
    cursorRef.current = "";
    setHasMoreHistory(true);
    setLoadingMsg(true);
    setShowScrollBottom(false);
    stickBottomRef.current = true;

    if (isSwitching) {
      setMessages([]);
      setJumpStack([]);
      setHighlightMsgId(null);
      setOnlyOwnerView(false);
      setOnlyRecalledView(false);
      setShowMsgSearch(false);
      setMsgSearchResults([]);
      api
        .getWatchedMembers(c.id)
        .then((u) => {
          if (chatRef.current?.id === c.id) setWatchedUids(u);
        })
        .catch(() => {});
    }

    // 本地清零普通未读与群主未读
    setChats((prev) =>
      prev.map((x) =>
        x.id === c.id ? { ...x, unread: 0, owner_unread: 0 } : x
      )
    );

    try {
      const page = await fetchPage(c.id);
      if (reqSeqRef.current !== reqId || chatRef.current?.id !== c.id) return;
      setMessages(page.messages);
      cursorRef.current = page.next_cursor;
      setHasMoreHistory(page.has_more);
      // 拉完最新消息后再推进一次已读水位线（服务端 + 本地群主未读同时清零）
      api.markChatRead(c.id).catch(() => {});
      requestAnimationFrame(() => scrollToBottom(false));
    } catch (e) {
      if (reqSeqRef.current === reqId) {
        onToast(`加载会话失败：${e}`);
      }
    } finally {
      if (reqSeqRef.current === reqId) {
        setLoadingMsg(false);
      }
    }
  }

  /** 上翻加载更早的历史消息（游标翻页），并保持视口位置 */
  async function loadHistory() {
    const c = chatRef.current;
    if (!c || loadingHistory || loadingMsg || !hasMoreHistory || !cursorRef.current) return;
    const targetId = c.id;
    setLoadingHistory(true);
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    try {
      const page = await fetchPage(targetId, cursorRef.current);
      if (chatRef.current?.id !== targetId) return;
      if (page.messages.length === 0) {
        setHasMoreHistory(false);
        onToast("已经翻到最早的聊天记录啦～");
        return;
      }
      cursorRef.current = page.next_cursor;
      setHasMoreHistory(page.has_more);
      setMessages((prev) => mergeMessagesAsc(prev, page.messages));
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          const delta = scrollRef.current.scrollHeight - prevHeight;
          scrollRef.current.scrollTop = prevTop + delta;
        }
      });
    } catch (e) {
      onToast(`加载历史失败：${e}`);
    } finally {
      setLoadingHistory(false);
    }
  }

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom < 80;
    stickBottomRef.current = nearBottom;
    setShowScrollBottom(distFromBottom > 220);

    if (el.scrollTop < 100 && hasMoreHistory && !loadingHistory && !loadingMsg) {
      loadHistory();
    }
  }

  async function sendMsg() {
    const c = chatRef.current;
    const text = msgInput.trim();
    if (!c || !text || sending) return;
    const targetId = c.id;
    setSending(true);
    try {
      await api.sendChatMessage(targetId, text);
      setMsgInput("");
      setChats((prev) =>
        prev.map((x) =>
          x.id === targetId
            ? { ...x, preview: text, updated_at: String(Math.floor(Date.now() / 1000)) }
            : x
        )
      );
      const page = await fetchPage(targetId);
      if (chatRef.current?.id === targetId) {
        if (!cursorRef.current) {
          cursorRef.current = page.next_cursor;
          setHasMoreHistory(page.has_more);
        }
        setMessages((prev) => mergeMessagesAsc(prev, page.messages));
        api.markChatRead(targetId).catch(() => {});
        requestAnimationFrame(() => scrollToBottom(true));
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      setSending(false);
    }
  }

  // 新消息到来时若视口原本贴底则自动跟随滚动
  useEffect(() => {
    if (stickBottomRef.current) {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  // 初次加载
  useEffect(() => {
    loadChats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 响应全局 ⌘R 刷新
  useEffect(() => {
    if (reloadSeq === 0) return;
    loadChats();
    if (chatRef.current) {
      selectChat(chatRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq]);

  // 监听后端后台防撤回静默巡检事件：无感更新会话列表的群主气泡 & 活跃会话的撤回标记
  useEffect(() => {
    const un = listen("chat-archive-updated", () => {
      loadChats(true);
      const cur = chatRef.current;
      if (cur && !loadingMsg) {
        api
          .getChatMessages(cur.id)
          .then((page) => {
            if (chatRef.current?.id !== cur.id) return;
            setMessages((prev) => mergeMessagesAsc(prev, page.messages));
            api.markChatRead(cur.id).catch(() => {});
          })
          .catch(() => {});
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, [loadChats, loadingMsg]);

  // 响应全局 ⌘F：若有选中会话则打开会话内多维搜索，否则聚焦左侧会话筛选
  useEffect(() => {
    const onFocusSearch = () => {
      if (chatRef.current) {
        setShowMsgSearch(true);
        setTimeout(() => {
          msgSearchInputRef.current?.focus();
          msgSearchInputRef.current?.select();
        }, 30);
      } else {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("weibolite:focus-chat-search", onFocusSearch);
    return () =>
      window.removeEventListener("weibolite:focus-chat-search", onFocusSearch);
  }, []);

  // 会话内本地归档多维检索（防抖）
  useEffect(() => {
    if (!showMsgSearch || !activeChat) {
      setMsgSearchResults([]);
      return;
    }
    const hasCriteria = Boolean(
      msgSearchQuery.trim() ||
        msgSearchSender.trim() ||
        msgSearchFrom ||
        msgSearchTo ||
        msgSearchOnlyOwner ||
        msgSearchOnlyRecalled
    );
    if (!hasCriteria) {
      setMsgSearchResults([]);
      return;
    }
    const chatId = activeChat.id;
    const timer = window.setTimeout(async () => {
      setSearchingArchive(true);
      try {
        const res = await api.searchChatArchive({
          chat_id: chatId,
          query: msgSearchQuery.trim(),
          sender: msgSearchSender.trim(),
          date_from: msgSearchFrom,
          date_to: msgSearchTo,
          only_owner: msgSearchOnlyOwner,
          only_recalled: msgSearchOnlyRecalled,
          limit: 120,
        });
        if (chatRef.current?.id === chatId) {
          setMsgSearchResults(res);
        }
      } catch {
        // ignore search errors
      } finally {
        setSearchingArchive(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    showMsgSearch,
    activeChat,
    msgSearchQuery,
    msgSearchSender,
    msgSearchFrom,
    msgSearchTo,
    msgSearchOnlyOwner,
    msgSearchOnlyRecalled,
  ]);

  // 拖拽调整会话列表宽度（macOS SplitView 分隔线）
  const startResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = listWidthRef.current;
      setResizing(true);

      const onMove = (ev: MouseEvent) => {
        const next = Math.min(420, Math.max(210, startW + (ev.clientX - startX)));
        setListWidth(next);
      };
      const onUp = () => {
        setResizing(false);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        onChatListWidthChange?.(listWidthRef.current);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [onChatListWidthChange]
  );

  // 开启实时轮询后每 10 秒刷新一次活跃会话
  useEffect(() => {
    if (!autoPoll || !activeChat) return;
    const targetId = activeChat.id;
    const timer = setInterval(() => {
      api
        .getChatMessages(targetId)
        .then((page) => {
          if (chatRef.current?.id !== targetId) return;
          setMessages((prev) => mergeMessagesAsc(prev, page.messages));
          api.markChatRead(targetId).catch(() => {});
        })
        .catch(() => {});
    }, 10000);
    return () => clearInterval(timer);
  }, [autoPoll, activeChat]);

  // 统一计算未读总数（排除本地已静音会话）并上报给导航栏角标
  useEffect(() => {
    const mutedSet = new Set(mutedChatIds);
    const total = chats.reduce(
      (s, c) => s + (mutedSet.has(c.id) ? 0 : c.unread || 0),
      0
    );
    onUnreadChange?.(total);
  }, [chats, mutedChatIds, onUnreadChange]);

  const pinnedSet = useMemo(() => new Set(pinnedChatIds), [pinnedChatIds]);
  const mutedSet = useMemo(() => new Set(mutedChatIds), [mutedChatIds]);

  const togglePinChat = useCallback(
    (chatId: string) => {
      const exists = pinnedChatIds.includes(chatId);
      const next = exists
        ? pinnedChatIds.filter((id) => id !== chatId)
        : [chatId, ...pinnedChatIds];
      onPinnedChatIdsChange?.(next);
      onToast(exists ? "已取消置顶" : "已置顶会话 📌");
    },
    [pinnedChatIds, onPinnedChatIdsChange, onToast]
  );

  const toggleMuteChat = useCallback(
    (chatId: string) => {
      const exists = mutedChatIds.includes(chatId);
      const next = exists
        ? mutedChatIds.filter((id) => id !== chatId)
        : [...mutedChatIds, chatId];
      onMutedChatIdsChange?.(next);
      onToast(exists ? "已恢复消息提醒" : "已设为本地静音（不计入未读红点）");
    },
    [mutedChatIds, onMutedChatIdsChange, onToast]
  );

  const dismissNoticeBanner = useCallback(
    (chatId: string, summary: string) => {
      onDismissedBannersChange?.({
        ...dismissedBanners,
        [chatId]: summary,
      });
    },
    [dismissedBanners, onDismissedBannersChange]
  );

  const handleChatRowContextMenu = useCallback(
    (e: React.MouseEvent, c: ChatItem) => {
      const isPinned = pinnedSet.has(c.id);
      const isMuted = mutedSet.has(c.id);
      const directUid = extractDirectUid(c);
      const items: ContextMenuEntry[] = [
        {
          label: isPinned ? "取消置顶" : "置顶会话",
          icon: <IconPin size={13} filled={isPinned} />,
          onSelect: () => togglePinChat(c.id),
        },
        {
          label: isMuted ? "取消静音" : "本地静音（免打扰）",
          icon: isMuted ? <IconBell size={13} /> : <IconBellOff size={13} />,
          onSelect: () => toggleMuteChat(c.id),
        },
      ];
      if (c.unread > 0 || (c.owner_unread ?? 0) > 0) {
        items.push({
          label: "标为已读",
          icon: <IconCheck size={13} />,
          onSelect: () => {
            setChats((prev) =>
              prev.map((x) =>
                x.id === c.id ? { ...x, unread: 0, owner_unread: 0 } : x
              )
            );
            api.markChatRead(c.id).catch(() => {});
          },
        });
      }
      if (!c.is_group && directUid && onOpenUser) {
        items.push({ type: "separator" });
        items.push({
          label: `查看 @${c.title} 的主页`,
          icon: <IconUser size={13} />,
          onSelect: () => onOpenUser(directUid),
        });
      } else if (c.is_group && c.group_url && onOpenUrl) {
        items.push({ type: "separator" });
        items.push({
          label: "在浏览器打开群主页",
          icon: <IconExternal size={13} />,
          onSelect: () => onOpenUrl(c.group_url!),
        });
      }
      showContextMenu(e, items);
    },
    [mutedSet, onOpenUrl, onOpenUser, pinnedSet, toggleMuteChat, togglePinChat]
  );

  const filteredChats = useMemo(() => {
    const list = chats.filter((c) => {
      if (filter === "group" && !c.is_group) return false;
      if (filter === "direct" && c.is_group) return false;
      if (filter === "unread" && c.unread <= 0 && (c.owner_unread ?? 0) <= 0)
        return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          c.title.toLowerCase().includes(q) ||
          c.preview.toLowerCase().includes(q)
        );
      }
      return true;
    });

    // 置顶分区排在最前（保持置顶顺序），非置顶保持原时间倒序
    const pinRank = new Map<string, number>();
    pinnedChatIds.forEach((id, i) => pinRank.set(id, i));
    return [...list].sort((a, b) => {
      const pa = pinRank.has(a.id) ? pinRank.get(a.id)! : Number.MAX_SAFE_INTEGER;
      const pb = pinRank.has(b.id) ? pinRank.get(b.id)! : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return 0;
    });
  }, [chats, filter, search, pinnedChatIds]);

  // ⌥↑ / ⌥↓ 快速切换上一条/下一条会话
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (filteredChats.length === 0) return;
      e.preventDefault();
      const idx = filteredChats.findIndex((c) => c.id === activeChat?.id);
      const nextIdx =
        e.key === "ArrowDown"
          ? (idx + 1) % filteredChats.length
          : (idx - 1 + filteredChats.length) % filteredChats.length;
      const target = filteredChats[nextIdx];
      if (target) selectChat(target);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredChats, activeChat]);

  // 计算当前聊天窗过滤后的可见消息与屏蔽统计
  const { visibleMessages, hiddenSystemCount, recalledInViewCount } = useMemo(() => {
    const mutedSet = new Set<ChatSystemKind>(mutedSystemKinds);
    let hiddenSys = 0;
    let recalledCnt = 0;
    const out: ChatMessage[] = [];

    for (const m of messages) {
      if (m.recalled) recalledCnt++;
      // 仅对系统空壳消息执行屏蔽；被防撤回保住原文的普通消息永远保留
      if (m.system_kind && !m.recalled && mutedSet.has(m.system_kind)) {
        hiddenSys++;
        continue;
      }
      if (onlyRecalledView && !m.recalled) {
        continue;
      }
      if (onlyOwnerView) {
        const isVip =
          Boolean(m.is_owner) ||
          (Boolean(m.sender_id) && watchedUids.includes(m.sender_id!));
        if (!isVip) continue;
      }
      out.push(m);
    }
    return {
      visibleMessages: out,
      hiddenSystemCount: hiddenSys,
      recalledInViewCount: recalledCnt,
    };
  }, [messages, mutedSystemKinds, onlyOwnerView, onlyRecalledView, watchedUids]);

  function toggleMutedKind(kind: ChatSystemKind) {
    const set = new Set<ChatSystemKind>(mutedSystemKinds);
    if (set.has(kind)) set.delete(kind);
    else set.add(kind);
    onMutedSystemKindsChange?.(Array.from(set));
  }

  const activeDirectUid = activeChat ? extractDirectUid(activeChat) : "";
  const latestBookmark = jumpStack.length > 0 ? jumpStack[jumpStack.length - 1] : null;

  return (
    <div className={`chats-container ${resizing ? "is-resizing" : ""}`}>
      {/* 左侧会话列表 */}
      <aside
        className="chat-sidebar"
        style={{ width: listWidth, minWidth: listWidth }}
      >
        <div
          className={`chat-sidebar-topbar ${sidebarCollapsed ? "with-traffic-lights" : ""}`}
          data-tauri-drag-region
        >
          {sidebarCollapsed && onToggleSidebar && (
            <button
              type="button"
              className="toolbar-icon-btn"
              onClick={onToggleSidebar}
              title="显示侧边栏 (⌥⌘S)"
            >
              <IconSidebar size={16} />
            </button>
          )}
          <div className="mac-search-field chat-search-field">
            <IconSearch size={13} className="mac-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="筛选会话…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="mac-search-clear"
                onClick={() => setSearch("")}
                title="清空筛选"
              >
                <IconClose size={10} />
              </button>
            )}
          </div>
          <button
            type="button"
            className={`toolbar-icon-btn ${loading ? "spinning" : ""}`}
            onClick={() => loadChats(false)}
            title="刷新会话列表"
          >
            <IconRefresh size={14} />
          </button>
        </div>

        <div className="chat-filter-bar">
          <div className="mac-segmented mac-segmented-sm chat-filter-seg" role="tablist">
            <button
              type="button"
              className={filter === "all" ? "active" : ""}
              onClick={() => setFilter("all")}
            >
              全部
            </button>
            <button
              type="button"
              className={filter === "group" ? "active" : ""}
              onClick={() => setFilter("group")}
            >
              群聊
            </button>
            <button
              type="button"
              className={filter === "direct" ? "active" : ""}
              onClick={() => setFilter("direct")}
            >
              私信
            </button>
            <button
              type="button"
              className={filter === "unread" ? "active" : ""}
              onClick={() => setFilter("unread")}
            >
              未读
            </button>
          </div>
        </div>

        {error && (
          <div className="error-tip">
            <span>{error}</span>
          </div>
        )}

        <div className="chat-list">
          {loading && chats.length === 0 && <div className="hint-center">正在加载会话…</div>}
          {!loading && filteredChats.length === 0 && (
            <div className="hint-center">暂无符合条件的群聊或私信喵～</div>
          )}
          {filteredChats.map((c) => {
            const isPinned = pinnedSet.has(c.id);
            const isMuted = mutedSet.has(c.id);
            return (
              <div
                key={c.id}
                className={`chat-item-row ${activeChat?.id === c.id ? "selected" : ""} ${
                  isPinned ? "is-pinned" : ""
                }`}
                onClick={() => selectChat(c)}
                onContextMenu={(e) => handleChatRowContextMenu(e, c)}
              >
                <div className="avatar-wrapper">
                  <img
                    className="chat-avatar"
                    src={imgProxy(c.avatar || DEFAULT_AVATAR)}
                    alt=""
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                    onError={(e) => {
                      const img = e.currentTarget;
                      if (img.dataset.fbk) return;
                      img.dataset.fbk = "1";
                      img.src = imgProxy(DEFAULT_AVATAR);
                    }}
                  />
                  {c.is_group && <span className="group-badge">群</span>}
                </div>
                <div className="chat-info">
                  <div className="chat-title-row">
                    <span className="chat-title-wrap">
                      <span className="chat-title">{c.title || "(未命名群聊)"}</span>
                      {isPinned && (
                        <span className="chat-pin-icon" title="已置顶">
                          <IconPin size={10} filled />
                        </span>
                      )}
                      {isMuted && (
                        <span className="chat-mute-icon" title="已静音">
                          <IconBellOff size={10} />
                        </span>
                      )}
                    </span>
                    {c.updated_at && (
                      <span className="chat-item-time">{prettyTime(c.updated_at)}</span>
                    )}
                  </div>
                  <div className="chat-preview-row">
                    <span className="chat-preview">
                      {formatChatPreview(c.preview) || "暂无最新消息"}
                    </span>
                    <div className="chat-badges-cluster">
                      {(c.owner_unread ?? 0) > 0 && (
                        <span
                          className="owner-unread-badge"
                          title={`群主${c.owner_name ? ` ${c.owner_name}` : ""} / 星标成员有 ${c.owner_unread} 条新发言`}
                        >
                          <IconCrown size={10} />
                          <span>{c.owner_unread! > 99 ? "99+" : c.owner_unread}</span>
                        </span>
                      )}
                      {c.unread > 0 && (
                        <span className={`unread-dot ${isMuted ? "is-muted" : ""}`}>
                          {c.unread > 99 ? "99+" : c.unread}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* SplitView 可拖拽分隔线 */}
      <div
        className="chat-split-handle"
        onMouseDown={startResize}
        title="拖动调整会话列表宽度"
      />

      {/* 右侧聊天窗口 */}
      <section className="chat-main">
        {activeChat ? (
          <>
            <header className="chat-header" data-tauri-drag-region>
              <div className="chat-header-left">
                <img
                  className={`chat-header-avatar ${activeDirectUid && onOpenUser ? "clickable" : ""}`}
                  src={imgProxy(activeChat.avatar || DEFAULT_AVATAR)}
                  alt={activeChat.title}
                  referrerPolicy="no-referrer"
                  onClick={() => {
                    if (activeDirectUid && onOpenUser) onOpenUser(activeDirectUid);
                  }}
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (img.dataset.fbk) return;
                    img.dataset.fbk = "1";
                    img.src = imgProxy(DEFAULT_AVATAR);
                  }}
                />
                <div className="header-info">
                  <div className="header-title-line">
                    {activeDirectUid && onOpenUser ? (
                      <button
                        type="button"
                        className="chat-header-user-btn"
                        onClick={() => onOpenUser(activeDirectUid)}
                        title={`查看 @${activeChat.title} 的主页`}
                      >
                        <span className="chat-header-title-text">{activeChat.title}</span>
                        <IconExternal size={12} />
                      </button>
                    ) : (
                      <h3 className="chat-header-title-text" title={activeChat.title}>
                        {activeChat.title}
                      </h3>
                    )}
                    {activeChat.is_group && (
                      <span className="header-group-tag">
                        {activeChat.group_no ? "粉丝群" : "群聊"}
                      </span>
                    )}
                  </div>
                  <div className="header-sub-row">
                    <span
                      className={`header-status-dot ${
                        mutedSet.has(activeChat.id) ? "muted" : "active"
                      }`}
                    />
                    <span className="type-label" title={`会话 ID: ${activeChat.id}`}>
                      {activeChat.is_group
                        ? [
                            activeChat.member_count
                              ? `${activeChat.member_count} 位成员`
                              : "微博群聊",
                            mutedSet.has(activeChat.id)
                              ? "已静音"
                              : activeChat.push_enabled === false
                                ? "免打扰"
                                : "提醒开启",
                          ].join(" · ")
                        : mutedSet.has(activeChat.id)
                          ? "微博私信 · 已静音"
                          : "微博私信"}
                    </span>
                    {activeChat.is_group && activeChat.owner_name && (
                      <span className="owner-meta-chip" title="本群群主">
                        <IconCrown size={10} />
                        <span>{activeChat.owner_name}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="header-actions">
                {activeChat.is_group && (
                  <button
                    type="button"
                    className={`chat-tool-pill ${onlyOwnerView ? "active-gold" : ""}`}
                    onClick={() => setOnlyOwnerView((v) => !v)}
                    title="只看群主与特别关注成员的发言"
                  >
                    <IconCrown size={12} />
                    <span>只看群主</span>
                  </button>
                )}

                {(recalledInViewCount > 0 || onlyRecalledView) && (
                  <button
                    type="button"
                    className={`chat-tool-pill ${onlyRecalledView ? "active-warn" : ""}`}
                    onClick={() => setOnlyRecalledView((v) => !v)}
                    title="只看本会话已防撤回保留的消息"
                  >
                    <IconShield size={12} />
                    <span>已撤回 {recalledInViewCount}</span>
                  </button>
                )}

                <button
                  type="button"
                  className={`toolbar-icon-btn ${showMsgSearch ? "is-active" : ""}`}
                  onClick={() => {
                    setShowMsgSearch((v) => {
                      const next = !v;
                      if (next) {
                        setTimeout(() => msgSearchInputRef.current?.focus(), 30);
                      }
                      return next;
                    });
                  }}
                  title="搜索聊天记录：内容 / 昵称 / 日期 (⌘F)"
                >
                  <IconSearch size={14} />
                </button>

                {activeChat.is_group && (
                  <div
                    className="chat-filter-popover-wrap"
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <button
                      ref={filterBtnRef}
                      type="button"
                      className={`chat-tool-pill chat-filter-trigger ${
                        showFilterPopover || mutedSystemKinds.length > 0 ? "active-gold" : ""
                      }`}
                      onClick={toggleFilterPopover}
                      title={`屏蔽群系统消息（当前已过滤 ${hiddenSystemCount} 条）`}
                    >
                      <IconFilter size={12} />
                      {hiddenSystemCount > 0 && (
                        <span className="filter-count-pill">{hiddenSystemCount}</span>
                      )}
                    </button>

                    {showFilterPopover &&
                      filterPopoverPos &&
                      createPortal(
                        <div
                          className="mac-popover chat-sys-popover"
                          style={{
                            top: filterPopoverPos.top,
                            right: filterPopoverPos.right,
                          }}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          <div className="mac-popover-title">屏蔽群系统消息</div>
                          <div className="chat-sys-options">
                            {SYSTEM_KIND_OPTIONS.map((opt) => {
                              const checked = mutedSystemKinds.includes(opt.kind);
                              return (
                                <label key={opt.kind} className="chat-sys-option-row">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleMutedKind(opt.kind)}
                                  />
                                  <div>
                                    <div className="chat-sys-opt-label">{opt.label}</div>
                                    <div className="chat-sys-opt-desc">{opt.desc}</div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                          <div className="mac-popover-foot">
                            本页已屏蔽 {hiddenSystemCount} 条噪音 · 右键成员可设特别关注
                          </div>
                        </div>,
                        document.body
                      )}
                  </div>
                )}

                <label className="poll-switch-mac" title="每 10 秒实时拉取当前会话">
                  <span className="poll-switch-text">轮询</span>
                  <span className="mac-switch mac-switch-sm">
                    <input
                      type="checkbox"
                      checked={autoPoll}
                      onChange={(e) => setAutoPoll(e.target.checked)}
                    />
                    <span className="mac-switch-track" />
                  </span>
                </label>

                <button
                  type="button"
                  className={`toolbar-icon-btn ${loadingMsg ? "spinning" : ""}`}
                  onClick={() => selectChat(activeChat)}
                  title="刷新本会话 (⌘R)"
                >
                  <IconRefresh size={14} />
                </button>

                <button
                  type="button"
                  className={`toolbar-icon-btn ${inspectorOpen ? "is-active" : ""}`}
                  onClick={() => onInspectorOpenChange?.(!inspectorOpen)}
                  title={inspectorOpen ? "收起资料面板" : "展开群资料 / 联系人面板"}
                >
                  <IconUsers size={15} />
                </button>
              </div>
            </header>

            {/* 群公告顶部横幅（可关闭；群公告更新后自动再提醒） */}
            {activeChat.is_group &&
              activeChat.summary &&
              dismissedBanners[activeChat.id] !== activeChat.summary && (
                <div className="chat-notice-banner" role="note">
                  <span className="chat-notice-icon">
                    <IconSparkles size={13} />
                  </span>
                  <span className="chat-notice-text" title={activeChat.summary}>
                    {activeChat.summary}
                  </span>
                  <button
                    type="button"
                    className="chat-notice-close"
                    onClick={() => dismissNoticeBanner(activeChat.id, activeChat.summary!)}
                    title="收起本条公告（可在右侧群资料查看）"
                  >
                    <IconClose size={12} />
                  </button>
                </div>
              )}

            {/* 多维聊天记录搜索面板（内容 & 昵称 & 日期 & 群主/已撤回） */}
            {showMsgSearch && (
              <div className="chat-archive-search-panel">
                <div className="chat-archive-search-row">
                  <div className="mac-search-field chat-archive-input">
                    <IconSearch size={13} className="mac-search-icon" />
                    <input
                      ref={msgSearchInputRef}
                      type="text"
                      placeholder="搜索聊天内容 / 链接…"
                      value={msgSearchQuery}
                      onChange={(e) => setMsgSearchQuery(e.target.value)}
                    />
                  </div>
                  <input
                    type="text"
                    className="chat-archive-mini-input"
                    placeholder="发送者昵称"
                    value={msgSearchSender}
                    onChange={(e) => setMsgSearchSender(e.target.value)}
                  />
                  <input
                    type="date"
                    className="chat-archive-date-input"
                    value={msgSearchFrom}
                    onChange={(e) => setMsgSearchFrom(e.target.value)}
                    title="开始日期"
                  />
                  <span className="chat-archive-date-sep">–</span>
                  <input
                    type="date"
                    className="chat-archive-date-input"
                    value={msgSearchTo}
                    onChange={(e) => setMsgSearchTo(e.target.value)}
                    title="结束日期"
                  />
                  <button
                    type="button"
                    className={`chat-tool-pill ${msgSearchOnlyOwner ? "active-gold" : ""}`}
                    onClick={() => setMsgSearchOnlyOwner((v) => !v)}
                  >
                    <IconCrown size={11} />
                    <span>群主</span>
                  </button>
                  <button
                    type="button"
                    className={`chat-tool-pill ${msgSearchOnlyRecalled ? "active-warn" : ""}`}
                    onClick={() => setMsgSearchOnlyRecalled((v) => !v)}
                  >
                    <IconShield size={11} />
                    <span>已撤回</span>
                  </button>
                  <button
                    type="button"
                    className="toolbar-icon-btn"
                    onClick={() => setShowMsgSearch(false)}
                    title="关闭搜索 (Esc)"
                  >
                    <IconClose size={13} />
                  </button>
                </div>

                {(searchingArchive ||
                  msgSearchResults.length > 0 ||
                  msgSearchQuery ||
                  msgSearchSender ||
                  msgSearchFrom ||
                  msgSearchTo ||
                  msgSearchOnlyOwner ||
                  msgSearchOnlyRecalled) && (
                  <div className="chat-archive-results">
                    {searchingArchive ? (
                      <div className="chat-archive-hint">正在检索本地归档…</div>
                    ) : msgSearchResults.length === 0 ? (
                      <div className="chat-archive-hint">
                        未在本地已归档消息（共 {activeChat.archived_count ?? messages.length}{" "}
                        条）中找到匹配项
                      </div>
                    ) : (
                      <>
                        <div className="chat-archive-count">
                          命中 {msgSearchResults.length} 条本地记录（点击即刻定位跳转）
                        </div>
                        <div className="chat-archive-list">
                          {msgSearchResults.map((hit) => (
                            <button
                              key={hit.id}
                              type="button"
                              className="chat-archive-hit"
                              onClick={() => {
                                const bm = captureCurrentReadingBookmark("回到搜索前位置");
                                jumpToMessageId(hit.id, bm);
                              }}
                            >
                              <div className="chat-archive-hit-meta">
                                <span className="chat-archive-hit-sender">
                                  {hit.is_owner && <IconCrown size={11} />}
                                  {hit.sender || (hit.is_self ? "自己" : "系统")}
                                </span>
                                {hit.recalled && (
                                  <span className="hit-recalled-tag">已撤回</span>
                                )}
                                <span className="chat-archive-hit-time">
                                  {prettyTime(hit.created_at)}
                                </span>
                              </div>
                              <div className="chat-archive-hit-text">
                                {formatChatPreview(hit.text) || "[多媒体消息]"}
                              </div>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="chat-messages-stage">
              <div className="chat-messages" ref={scrollRef} onScroll={onScroll}>
                {loadingHistory && <div className="hint-center">正在加载更早的消息…</div>}
                {!hasMoreHistory && visibleMessages.length > 0 && (
                  <div className="history-end">— 已到最早消息 —</div>
                )}
                {loadingMsg && messages.length === 0 && (
                  <div className="hint-center">正在同步消息…</div>
                )}
                {!loadingMsg && visibleMessages.length === 0 && (
                  <div className="hint-center">
                    {onlyOwnerView
                      ? "当前已加载消息中还没有群主 / 特别关注成员的发言，可向上翻加载更早记录～"
                      : onlyRecalledView
                      ? "本会话暂未截获到被撤回的消息哦～"
                      : "还没有历史记录呢～打个招呼吧！"}
                  </div>
                )}

                {visibleMessages.map((m, idx) => {
                  const dayKeyOf = (mm: ChatMessage) => {
                    const t = weiboTime(mm.created_at);
                    return t ? new Date(t).toDateString() : "";
                  };
                  const showDay =
                    idx === 0 || dayKeyOf(m) !== dayKeyOf(visibleMessages[idx - 1]);
                  const isHighlighted = highlightMsgId === m.id;
                  // 同一人 5 分钟内的连续发言合并成一组：只在首条显示头像、昵称和时间
                  const prev = idx > 0 ? visibleMessages[idx - 1] : null;
                  const grouped = Boolean(
                    prev &&
                      !showDay &&
                      !(prev.system_kind && !prev.recalled) &&
                      prev.is_self === m.is_self &&
                      (prev.sender_id || prev.sender || "") === (m.sender_id || m.sender || "") &&
                      Math.abs((weiboTime(m.created_at) || 0) - (weiboTime(prev.created_at) || 0)) <
                        5 * 60 * 1000
                  );

                  // 未被屏蔽的纯系统提示条用居中极简样式渲染
                  if (m.system_kind && !m.recalled) {
                    return (
                      <Fragment key={m.id || idx}>
                        {showDay && (
                          <div className="date-divider">
                            {dayLabel(weiboTime(m.created_at))}
                          </div>
                        )}
                        <div
                          className={`chat-system-pill ${isHighlighted ? "msg-jump-highlight" : ""}`}
                          data-msg-id={m.id}
                        >
                          <span>{m.text || "[系统提示]"}</span>
                        </div>
                      </Fragment>
                    );
                  }

                  const canOpenProfile = Boolean(
                    !m.is_self &&
                      ((m.sender_id && onOpenUser) || (m.sender && onOpenUserByName))
                  );
                  const isWatched =
                    Boolean(m.sender_id) && watchedUids.includes(m.sender_id!);

                  return (
                    <Fragment key={m.id || idx}>
                      {showDay && (
                        <div className="date-divider">
                          {dayLabel(weiboTime(m.created_at))}
                        </div>
                      )}
                      <div
                        data-msg-id={m.id}
                        className={`msg-bubble-wrapper ${m.is_self ? "self" : "other"} ${
                          grouped ? "grouped" : ""
                        } ${isHighlighted ? "msg-jump-highlight" : ""}`}
                        title={grouped ? prettyTime(m.created_at) : undefined}
                        onContextMenu={(e) => handleMessageContextMenu(e, m)}
                      >
                        {grouped ? (
                          !m.is_self || currentUser?.avatar ? (
                            <span className="msg-avatar-spacer" aria-hidden="true" />
                          ) : null
                        ) : !m.is_self ? (
                          <img
                            className={`msg-avatar ${canOpenProfile ? "clickable" : ""}`}
                            src={imgProxy(m.avatar || DEFAULT_AVATAR)}
                            alt={m.sender}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            title={canOpenProfile ? `查看 @${m.sender} 的主页` : undefined}
                            onClick={canOpenProfile ? () => handleOpenSender(m) : undefined}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img.dataset.fbk) return;
                              img.dataset.fbk = "1";
                              img.src = imgProxy(DEFAULT_AVATAR);
                            }}
                          />
                        ) : currentUser?.avatar ? (
                          <img
                            className="msg-avatar msg-avatar-self clickable"
                            src={imgProxy(currentUser.avatar)}
                            alt={currentUser.screen_name || "我"}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            title={
                              currentUser.screen_name
                                ? `${currentUser.screen_name} · 查看我的主页`
                                : "查看我的主页"
                            }
                            onClick={() => currentUser.uid && onOpenUser?.(currentUser.uid)}
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img.dataset.fbk) return;
                              img.dataset.fbk = "1";
                              img.src = imgProxy(DEFAULT_AVATAR);
                            }}
                          />
                        ) : null}
                        <div className="msg-body">
                          {!grouped && (
                          <div className={`msg-sender-line ${m.is_self ? "self" : ""}`}>
                            {m.is_self ? (
                              <>
                                <span className="msg-sender self-name">
                                  {currentUser?.screen_name || m.sender || "我"}
                                </span>
                                <span className="msg-meta-time">
                                  {prettyTime(m.created_at)}
                                </span>
                              </>
                            ) : (
                              <>
                                {(activeChat.is_group || m.sender) && (
                                  <span
                                    className={`msg-sender ${canOpenProfile ? "clickable" : ""}`}
                                    title={canOpenProfile ? `查看 @${m.sender} 的主页` : undefined}
                                    onClick={canOpenProfile ? () => handleOpenSender(m) : undefined}
                                  >
                                    {m.sender || activeChat.title}
                                  </span>
                                )}
                                {m.is_owner && (
                                  <span className="msg-role-badge owner" title="本群群主">
                                    <IconCrown size={10} />
                                    <span>群主</span>
                                  </span>
                                )}
                                {!m.is_owner && isWatched && (
                                  <span
                                    className="msg-role-badge watched"
                                    title="已特别关注（右键可取消）"
                                  >
                                    <IconStar size={10} filled />
                                    <span>特别关注</span>
                                  </span>
                                )}
                                <span className="msg-meta-time">
                                  {prettyTime(m.created_at)}
                                </span>
                              </>
                            )}
                          </div>
                          )}
                          <ChatBubbleContent
                            message={m}
                            onPreviewImage={handlePreviewImage}
                            onContextMenuImage={handleChatImageContextMenu}
                            onOpenUrl={onOpenUrl}
                            onJumpToQuote={handleJumpToQuote}
                            resolveQuoteAuthor={resolveQuoteAuthor}
                            onToast={onToast}
                          />
                        </div>
                      </div>
                    </Fragment>
                  );
                })}
              </div>

              {/* 右下角悬浮阅读导航胶囊：一键返回原阅读/引用位置 + 查看最新消息 */}
              <div className="chat-floating-nav">
                {latestBookmark && (
                  <div className="chat-return-pill-wrap">
                    <button
                      type="button"
                      className="chat-return-bookmark-btn"
                      onClick={returnToPreviousBookmark}
                      title="一键返回跳转前的阅读位置"
                    >
                      <IconUndo size={12} />
                      <span>
                        {latestBookmark.label}
                        {jumpStack.length > 1 ? ` (${jumpStack.length})` : ""}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="chat-return-dismiss"
                      onClick={() => setJumpStack([])}
                      title="清除返回标记"
                    >
                      <IconClose size={10} />
                    </button>
                  </div>
                )}

                {showScrollBottom && (
                  <button
                    type="button"
                    className="chat-scroll-bottom-btn"
                    onClick={jumpToLatestWithBookmark}
                    title="跳到底部看最新消息（会自动记住当前阅读位置，可一键返回）"
                  >
                    <IconArrowDown size={12} />
                    <span>最新消息</span>
                  </button>
                )}
              </div>
            </div>

            <footer className="chat-input-area">
              <textarea
                placeholder={
                  activeChat.is_group
                    ? `发消息到「${activeChat.title}」…`
                    : `给 ${activeChat.title} 发私信…`
                }
                ref={msgInputRef}
                value={msgInput}
                onChange={(e) => setMsgInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    sendMsg();
                  }
                }}
                rows={1}
              />
              <div className="input-bar-foot">
                <span className="tip">
                  Enter 发送 · Shift+Enter 换行 · ⌥↑/↓ 切换会话 · ⌘F 搜索
                </span>
                <button
                  type="button"
                  className="primary send-btn"
                  disabled={sending || !msgInput.trim()}
                  onClick={sendMsg}
                >
                  <span>{sending ? "发送中…" : "发送"}</span>
                  <IconSend size={13} />
                </button>
              </div>
            </footer>
          </>
        ) : (
          <div className="chat-placeholder">
            <p>在左侧选择一个群聊或私信会话开始聊天</p>
          </div>
        )}
      </section>

      {/* 右侧群资料 / 联系人 Inspector 面板 */}
      {inspectorOpen && activeChat && (
        <ChatInspector
          chat={activeChat}
          messages={messages}
          currentUser={currentUser}
          watchedUids={watchedUids}
          pinned={pinnedSet.has(activeChat.id)}
          muted={mutedSet.has(activeChat.id)}
          onlyOwnerView={onlyOwnerView}
          onTogglePin={() => togglePinChat(activeChat.id)}
          onToggleMute={() => toggleMuteChat(activeChat.id)}
          onToggleOnlyOwner={() => setOnlyOwnerView((v) => !v)}
          onClose={() => onInspectorOpenChange?.(false)}
          onOpenUser={onOpenUser}
          onOpenUserByName={onOpenUserByName}
          onOpenUrl={onOpenUrl}
          onPreviewImage={handlePreviewImage}
          onContextMenuImage={handleChatImageContextMenu}
          onToggleWatchUser={toggleWatchUser}
        />
      )}
    </div>
  );
}
