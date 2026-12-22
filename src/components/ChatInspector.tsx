import { useEffect, useMemo, useState } from "react";
import { api, imgProxy, prettyTime } from "../lib/api";
import type { ChatItem, ChatLink, ChatMessage, UserBrief } from "../lib/types";
import {
  IconBell,
  IconBellOff,
  IconClose,
  IconCrown,
  IconExternal,
  IconImage,
  IconLink,
  IconPin,
  IconStar,
  IconUser,
} from "./Icons";

const DEFAULT_AVATAR =
  "https://h5.sinaimg.cn/upload/108/1866/2022/11/02/default_avatar_male_180.png";

interface MemberEntry {
  uid: string;
  name: string;
  avatar: string;
  role?: "owner" | "admin" | "self" | "watched";
}

interface Props {
  chat: ChatItem;
  messages: ChatMessage[];
  currentUser: UserBrief | null;
  watchedUids: string[];
  pinned: boolean;
  muted: boolean;
  onlyOwnerView: boolean;
  onTogglePin: () => void;
  onToggleMute: () => void;
  onToggleOnlyOwner: () => void;
  onClose: () => void;
  onOpenUser?: (uid: string) => void;
  onOpenUserByName?: (name: string) => void;
  onOpenUrl?: (url: string) => void;
  onPreviewImage: (url: string, thumb?: string) => void;
  onContextMenuImage?: (e: React.MouseEvent, url: string, thumb?: string) => void;
  onToggleWatchUser?: (uid: string, name: string) => void;
}

function formatDateYmd(ts?: number | null): string {
  if (!ts || ts <= 0) return "";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export default function ChatInspector({
  chat,
  messages,
  currentUser,
  watchedUids,
  pinned,
  muted,
  onlyOwnerView,
  onTogglePin,
  onToggleMute,
  onToggleOnlyOwner,
  onClose,
  onOpenUser,
  onOpenUserByName,
  onOpenUrl,
  onPreviewImage,
  onContextMenuImage,
  onToggleWatchUser,
}: Props) {
  const [briefMap, setBriefMap] = useState<Record<string, UserBrief>>({});
  const [showAllMembers, setShowAllMembers] = useState(false);

  // 重置展开状态并按需拉取群主 / 管理员资料（后端带内存缓存，零闪烁）
  useEffect(() => {
    setShowAllMembers(false);
    if (!chat.is_group) return;
    const uids: string[] = [];
    if (chat.owner_uid) uids.push(chat.owner_uid);
    if (chat.admin_uids) {
      for (const a of chat.admin_uids) {
        if (a && !uids.includes(a)) uids.push(a);
      }
    }
    if (uids.length === 0) return;
    let alive = true;
    api
      .getUsersBrief(uids)
      .then((list) => {
        if (!alive) return;
        setBriefMap((prev) => {
          const next = { ...prev };
          for (const b of list) next[b.uid] = b;
          return next;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [chat.id, chat.is_group, chat.owner_uid, chat.admin_uids]);

  // 汇总已知成员：群主 → 管理员 → 特别关注 → 自己 → 近期活跃发言成员
  const members = useMemo<MemberEntry[]>(() => {
    if (!chat.is_group) return [];
    const byKey = new Map<string, MemberEntry>();
    const adminSet = new Set(chat.admin_uids || []);
    const watchedSet = new Set(watchedUids);

    const put = (entry: MemberEntry) => {
      const key = entry.uid || `name:${entry.name}`;
      if (!key) return;
      const old = byKey.get(key);
      if (!old) {
        byKey.set(key, entry);
      } else {
        byKey.set(key, {
          uid: old.uid || entry.uid,
          name: old.name && !old.name.startsWith("UID ") ? old.name : entry.name || old.name,
          avatar: old.avatar || entry.avatar,
          role: old.role || entry.role,
        });
      }
    };

    if (chat.owner_uid) {
      const b = briefMap[chat.owner_uid];
      put({
        uid: chat.owner_uid,
        name: b?.screen_name || chat.owner_name || "群主",
        avatar: b?.avatar || "",
        role: "owner",
      });
    }

    for (const auid of chat.admin_uids || []) {
      const b = briefMap[auid];
      put({
        uid: auid,
        name: b?.screen_name || "管理员",
        avatar: b?.avatar || "",
        role: auid === chat.owner_uid ? "owner" : "admin",
      });
    }

    if (currentUser?.uid) {
      put({
        uid: currentUser.uid,
        name: currentUser.screen_name || "我",
        avatar: currentUser.avatar || "",
        role:
          currentUser.uid === chat.owner_uid
            ? "owner"
            : adminSet.has(currentUser.uid)
              ? "admin"
              : "self",
      });
    }

    // 从最近消息倒序补充活跃成员（保持最近说话的人靠前）
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.system_kind || (!m.sender && !m.sender_id)) continue;
      const uid = m.sender_id || (m.is_self && currentUser?.uid ? currentUser.uid : "");
      const role: MemberEntry["role"] =
        m.is_owner || (uid && uid === chat.owner_uid)
          ? "owner"
          : uid && adminSet.has(uid)
            ? "admin"
            : m.is_self
              ? "self"
              : uid && watchedSet.has(uid)
                ? "watched"
                : undefined;
      put({
        uid,
        name: m.sender || (m.is_self ? currentUser?.screen_name || "我" : "成员"),
        avatar: m.avatar || (m.is_self ? currentUser?.avatar || "" : ""),
        role,
      });
    }

    const rank = (r?: MemberEntry["role"]) => {
      if (r === "owner") return 0;
      if (r === "admin") return 1;
      if (r === "watched") return 2;
      if (r === "self") return 3;
      return 4;
    };

    return Array.from(byKey.values()).sort((a, b) => rank(a.role) - rank(b.role));
  }, [chat, messages, briefMap, currentUser, watchedUids]);

  // 汇总当前会话已加载消息中的共享图片
  const sharedImages = useMemo(() => {
    const out: { url: string; thumb: string }[] = [];
    const seen = new Set<string>();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m.media) continue;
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
        const full = md.url || md.preview_url;
        if (!full || seen.has(full)) continue;
        seen.add(full);
        out.push({ url: full, thumb: md.preview_url || full });
      }
    }
    return out;
  }, [messages]);

  // 汇总当前会话中分享的链接 / 微博卡片
  const sharedLinks = useMemo<ChatLink[]>(() => {
    const out: ChatLink[] = [];
    const seen = new Set<string>();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m.links) continue;
      for (const l of m.links) {
        const key = l.long_url || l.short_url;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(l);
      }
    }
    return out.slice(0, 12);
  }, [messages]);

  const directUid = !chat.is_group ? chat.id.match(/(\d{5,})/)?.[1] || "" : "";
  const displayedMembers = showAllMembers ? members : members.slice(0, 12);
  const memberSubtitle = chat.is_group
    ? [
        chat.member_count ? `${chat.member_count} 位成员` : null,
        chat.updated_at ? `最近活跃 ${prettyTime(chat.updated_at)}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : [
        directUid ? `UID ${directUid}` : "微博私信",
        chat.updated_at ? `最近活跃 ${prettyTime(chat.updated_at)}` : null,
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <aside className="chat-inspector" aria-label={chat.is_group ? "群资料" : "会话资料"}>
      <header className="chat-inspector-header" data-tauri-drag-region>
        <span className="chat-inspector-title">{chat.is_group ? "群资料" : "联系人资料"}</span>
        <button
          type="button"
          className="toolbar-icon-btn"
          onClick={onClose}
          title="收起资料面板"
        >
          <IconClose size={14} />
        </button>
      </header>

      <div className="chat-inspector-scroll">
        {/* 头部信息卡片 */}
        <div className="inspector-hero">
          <img
            className={`inspector-avatar ${!chat.is_group && directUid ? "clickable" : ""}`}
            src={imgProxy(chat.avatar || DEFAULT_AVATAR)}
            alt={chat.title}
            referrerPolicy="no-referrer"
            onClick={() => {
              if (!chat.is_group && directUid) onOpenUser?.(directUid);
            }}
            onError={(e) => {
              const img = e.currentTarget;
              if (img.dataset.fbk) return;
              img.dataset.fbk = "1";
              img.src = imgProxy(DEFAULT_AVATAR);
            }}
          />
          <h4 className="inspector-name" title={chat.title}>
            {chat.title || "(未命名会话)"}
          </h4>
          {memberSubtitle && <div className="inspector-subtitle">{memberSubtitle}</div>}

          <div className="inspector-tags">
            {chat.is_group ? (
              <>
                <span className="inspector-tag warm">
                  {chat.group_no ? `群号 ${chat.group_no}` : "粉丝群"}
                </span>
                <span className="inspector-tag">
                  {muted
                    ? "本地已静音"
                    : chat.push_enabled === false
                      ? "免打扰"
                      : "提醒开启"}
                </span>
              </>
            ) : (
              <span className="inspector-tag warm">私信对话</span>
            )}
          </div>

          {/* 快捷操作双按钮（置顶 / 静音） */}
          <div className="inspector-quick-grid">
            <button
              type="button"
              className={`inspector-action-btn ${pinned ? "active-warm" : ""}`}
              onClick={onTogglePin}
              title={pinned ? "取消置顶会话" : "置顶该会话到列表最上方"}
            >
              <IconPin size={13} filled={pinned} />
              <span>{pinned ? "已置顶" : "置顶"}</span>
            </button>
            <button
              type="button"
              className={`inspector-action-btn ${muted ? "active-muted" : ""}`}
              onClick={onToggleMute}
              title={muted ? "取消本地静音" : "本地静音（不计入未读红点）"}
            >
              {muted ? <IconBellOff size={13} /> : <IconBell size={13} />}
              <span>{muted ? "已静音" : "静音"}</span>
            </button>
          </div>

          {chat.is_group ? (
            <div className="inspector-sub-actions">
              <button
                type="button"
                className={`inspector-mini-btn ${onlyOwnerView ? "active-warm" : ""}`}
                onClick={onToggleOnlyOwner}
              >
                <IconCrown size={12} />
                <span>{onlyOwnerView ? "正在只看群主" : "只看群主发言"}</span>
              </button>
              {chat.group_url && (
                <button
                  type="button"
                  className="inspector-mini-btn"
                  onClick={() => onOpenUrl?.(chat.group_url!)}
                  title="打开微博群主页"
                >
                  <IconExternal size={12} />
                  <span>群主页</span>
                </button>
              )}
            </div>
          ) : (
            directUid && (
              <div className="inspector-sub-actions">
                <button
                  type="button"
                  className="inspector-mini-btn"
                  onClick={() => onOpenUser?.(directUid)}
                >
                  <IconUser size={12} />
                  <span>查看微博主页</span>
                </button>
              </div>
            )
          )}
        </div>

        {/* 群公告 / 群简介 */}
        {chat.is_group && (
          <section className="inspector-card">
            <div className="inspector-card-head">
              <span className="inspector-card-title">群公告 / 简介</span>
              {chat.create_time && (
                <span className="inspector-card-meta">
                  建于 {formatDateYmd(chat.create_time)}
                </span>
              )}
            </div>
            <p className={`inspector-notice-body ${chat.summary ? "" : "empty"}`}>
              {chat.summary || "群主暂未填写群公告或简介"}
            </p>
            {(chat.archived_count ?? 0) > 0 && (
              <div className="inspector-stats-strip">
                <span>本地归档 {chat.archived_count} 条</span>
                {(chat.recalled_count ?? 0) > 0 && (
                  <span>· 防撤回 {chat.recalled_count} 条</span>
                )}
              </div>
            )}
          </section>
        )}

        {/* 群成员网格 */}
        {chat.is_group && (
          <section className="inspector-card">
            <div className="inspector-card-head">
              <span className="inspector-card-title">群成员</span>
              <span className="inspector-card-meta">
                {chat.member_count ? `${chat.member_count} 人` : `${members.length} 位活跃`}
              </span>
            </div>
            {displayedMembers.length === 0 ? (
              <div className="inspector-empty">暂无已识别的活跃成员</div>
            ) : (
              <>
                <div className="inspector-member-grid">
                  {displayedMembers.map((m) => (
                    <button
                      key={m.uid || m.name}
                      type="button"
                      className="inspector-member-cell"
                      title={
                        m.role === "owner"
                          ? `${m.name}（群主 · 点击看主页）`
                          : m.role === "admin"
                            ? `${m.name}（管理员 · 点击看主页）`
                            : m.role === "self"
                              ? `${m.name}（我）`
                              : `${m.name}（点击看主页 · 右键特别关注）`
                      }
                      onClick={() => {
                        if (m.uid && onOpenUser) onOpenUser(m.uid);
                        else if (m.name && onOpenUserByName) onOpenUserByName(m.name);
                      }}
                      onContextMenu={(e) => {
                        if (
                          m.uid &&
                          m.role !== "owner" &&
                          m.role !== "self" &&
                          onToggleWatchUser
                        ) {
                          e.preventDefault();
                          onToggleWatchUser(m.uid, m.name);
                        }
                      }}
                    >
                      <div className="inspector-member-avatar-wrap">
                        <img
                          className="inspector-member-avatar"
                          src={imgProxy(m.avatar || DEFAULT_AVATAR)}
                          alt={m.name}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          onError={(e) => {
                            const img = e.currentTarget;
                            if (img.dataset.fbk) return;
                            img.dataset.fbk = "1";
                            img.src = imgProxy(DEFAULT_AVATAR);
                          }}
                        />
                        {m.role === "owner" && (
                          <span className="member-corner-badge owner" title="群主">
                            <IconCrown size={8} />
                          </span>
                        )}
                        {m.role === "watched" && (
                          <span className="member-corner-badge watched" title="特别关注">
                            <IconStar size={8} filled />
                          </span>
                        )}
                      </div>
                      <span className="inspector-member-name">
                        {m.role === "self" ? `${m.name} (我)` : m.name}
                      </span>
                    </button>
                  ))}
                </div>
                {members.length > 12 && (
                  <button
                    type="button"
                    className="inspector-expand-btn"
                    onClick={() => setShowAllMembers((v) => !v)}
                  >
                    {showAllMembers ? "收起成员" : `查看全部已见成员 (${members.length})`}
                  </button>
                )}
              </>
            )}
          </section>
        )}

        {/* 共享图片 */}
        <section className="inspector-card">
          <div className="inspector-card-head">
            <span className="inspector-card-title">
              <IconImage size={12} /> 共享图片
            </span>
            <span className="inspector-card-meta">{sharedImages.length}</span>
          </div>
          {sharedImages.length === 0 ? (
            <div className="inspector-empty">当前加载记录中还没有图片</div>
          ) : (
            <div className="inspector-media-grid">
              {sharedImages.slice(0, 9).map((img, i) => (
                <button
                  key={img.url + i}
                  type="button"
                  className="inspector-media-thumb"
                  onClick={() => onPreviewImage(img.url, img.thumb)}
                  onContextMenu={(e) => onContextMenuImage?.(e, img.url, img.thumb)}
                  title="点击放大 · 右键复制图片"
                >
                  <img
                    src={imgProxy(img.thumb)}
                    alt=""
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                  />
                </button>
              ))}
            </div>
          )}
        </section>

        {/* 分享内容 / 链接 */}
        <section className="inspector-card">
          <div className="inspector-card-head">
            <span className="inspector-card-title">
              <IconLink size={12} /> 分享内容
            </span>
            <span className="inspector-card-meta">{sharedLinks.length}</span>
          </div>
          {sharedLinks.length === 0 ? (
            <div className="inspector-empty">暂无分享链接或微博卡片</div>
          ) : (
            <div className="inspector-links-list">
              {sharedLinks.map((lnk, i) => {
                const target = lnk.long_url || lnk.short_url;
                const label = lnk.title || lnk.short_url || lnk.long_url;
                return (
                  <button
                    key={target + i}
                    type="button"
                    className="inspector-link-item"
                    onClick={() => onOpenUrl?.(target)}
                    title={target}
                  >
                    <IconLink size={12} className="inspector-link-icon" />
                    <span className="inspector-link-text">{label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
