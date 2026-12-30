import { useEffect, useState } from "react";
import { api, prettyTime, imgProxy } from "../lib/api";
import { copyImageToClipboard, copyPlainText, showContextMenu, stripHtml } from "../lib/contextMenuBus";
import type { CommentItem, WeiboItem } from "../lib/types";
import type { ContextMenuEntry } from "./ContextMenu";
import {
  IconComment,
  IconCopy,
  IconExternal,
  IconHeart,
  IconHistory,
  IconImage,
  IconRepost,
  IconShield,
  IconUser,
} from "./Icons";
import { buildGallery, toLargePic, type LightboxState } from "./Lightbox";
import GridImage from "./GridImage";
import RichText from "./RichText";
import FollowBadge from "./FollowBadge";
import { followCheck } from "../lib/followCheck";

const DEFAULT_AVATAR = "https://h5.sinaimg.cn/upload/108/1866/2022/11/02/default_avatar_male_180.png";

/** 兜底识别并剥离微博长文末尾残留的「...全文 / …全文 / ...展开 / <a>全文</a> / <span>展开</span>」 */
function stripResidualTruncateTail(raw: string): { clean: string; hadTail: boolean } {
  if (!raw) return { clean: "", hadTail: false };
  const trimmed = raw.replace(/[\s\u200b\ufeff\u200c\u200d]+$/g, "");
  // 1. HTML 截断尾巴
  const htmlRe = /(?:[\s\u200b\ufeff….]+)?(?:<a\b[^>]*>\s*(?:全文|展开)\s*<\/a>|<span\b[^>]*>\s*(?:展开|全文)\s*<\/span>)$/i;
  if (htmlRe.test(trimmed)) {
    return {
      clean: trimmed.replace(htmlRe, "").replace(/[\s\u200b\ufeff….]+$/g, ""),
      hadTail: true,
    };
  }
  // 2. 纯文本截断尾巴（例如 "...全文" / "…全文" / "...展开"）
  const plainRe = /(?:…|\.{2,})[\s\u200b\ufeff]*(?:全文|展开)$/;
  if (plainRe.test(trimmed)) {
    return {
      clean: trimmed.replace(plainRe, "").replace(/[\s\u200b\ufeff….]+$/g, ""),
      hadTail: true,
    };
  }
  return { clean: raw, hadTail: false };
}

interface Props {
  w: WeiboItem;
  onToast: (msg: string) => void;
  /** 关注状态变化后通知外部刷新 */
  onFollowChange?: () => void;
  /** 点击头像/昵称进用户主页（按 uid） */
  onOpenUser?: (uid: string) => void;
  /** 只有昵称没有 uid 时（@提及、部分评论者），由外部解析后再打开 */
  onOpenUserByName?: (name: string) => void;
  /** 点击 #话题# 跳到搜索 */
  onOpenTopic?: (topic: string) => void;
  /** 点击链接（未传时默认用系统浏览器打开） */
  onUrl?: (url: string) => void;
  /** 全局统一 Portal 图片灯箱 */
  onOpenLightbox?: (state: LightboxState) => void;
  /** 初始默认展开评论 */
  initialCommentsExpanded?: boolean;
}

/** 智能网格图片展示组件（单图自适应/2图双列/4图四宫格/多图九宫格） */
function PicGrid({
  pics,
  onPreview,
  onContextMenuPic,
}: {
  pics: string[];
  onPreview: (index: number) => void;
  onContextMenuPic?: (e: React.MouseEvent, index: number) => void;
}) {
  if (!pics || pics.length === 0) return null;
  const count = pics.length;

  if (count === 1) {
    return (
      <div className="pic-single">
        <GridImage
          src={imgProxy(pics[0])}
          onClick={() => onPreview(0)}
          onContextMenu={(e) => onContextMenuPic?.(e, 0)}
          className="pic-clickable"
        />
      </div>
    );
  }

  if (count === 2) {
    return (
      <div className="pic-grid-2">
        {pics.map((p, i) => (
          <GridImage
            key={i}
            src={imgProxy(p)}
            onClick={() => onPreview(i)}
            onContextMenu={(e) => onContextMenuPic?.(e, i)}
            className="pic-clickable"
          />
        ))}
      </div>
    );
  }

  if (count === 4) {
    return (
      <div className="pic-grid-4">
        {pics.map((p, i) => (
          <GridImage
            key={i}
            src={imgProxy(p)}
            onClick={() => onPreview(i)}
            onContextMenu={(e) => onContextMenuPic?.(e, i)}
            className="pic-clickable"
          />
        ))}
      </div>
    );
  }

  return (
    <div className="pic-grid-multi">
      {pics.slice(0, 9).map((p, i) => (
        <GridImage
          key={i}
          src={imgProxy(p)}
          onClick={() => onPreview(i)}
          onContextMenu={(e) => onContextMenuPic?.(e, i)}
          className="pic-clickable"
        />
      ))}
    </div>
  );
}

function VideoPlayer({ url, cover }: { url: string; cover?: string }) {
  const [src, setSrc] = useState(() => imgProxy(url));
  const [failed, setFailed] = useState(false);

  // 同一条卡片被复用展示别的微博时，复位视频源与失败态
  useEffect(() => {
    setSrc(imgProxy(url));
    setFailed(false);
  }, [url]);

  // 高清流偶尔被代理缓存到半截响应，换一个带时间戳的 URL 重新走一遍代理
  function retry() {
    const base = imgProxy(url);
    setFailed(false);
    setSrc(`${base}${base.includes("?") ? "&" : "?"}_retry=${Date.now()}`);
  }

  return (
    <div className="weibo-video-box">
      <video
        key={src}
        className="weibo-video-element"
        controls
        playsInline
        preload="none"
        src={src}
        poster={cover ? imgProxy(cover) : undefined}
        onError={() => setFailed(true)}
      />
      {failed && (
        <button
          type="button"
          className="video-error-overlay"
          onClick={retry}
          title="重新加载视频"
        >
          视频加载失败，点此重试
        </button>
      )}
    </div>
  );
}

/** 单条微博卡片（时间线 / 搜索结果共用），带点赞、评论、关注交互 */
export default function WeiboCard({
  w,
  onToast,
  onFollowChange,
  onOpenUser,
  onOpenUserByName,
  onOpenTopic,
  onUrl,
  onOpenLightbox,
  initialCommentsExpanded,
}: Props) {
  const [liked, setLiked] = useState(false);
  // 本地乐观计数（点赞 +1、发评论 +1），给按钮数量即时反馈
  const [likeBonus, setLikeBonus] = useState(0);
  const [commentBonus, setCommentBonus] = useState(0);
  const [following, setFollowing] = useState(w.following);
  const [showComments, setShowComments] = useState(Boolean(initialCommentsExpanded));
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [sending, setSending] = useState(false);
  // 长文全文展开（外层正文）
  const [expanded, setExpanded] = useState(false);
  const [fullText, setFullText] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  // 转发原微博长文全文展开
  const [rtExpanded, setRtExpanded] = useState(false);
  const [rtFullText, setRtFullText] = useState<string | null>(null);
  const [loadingRtFull, setLoadingRtFull] = useState(false);
  // 本地归档的编辑历史版本展开对比
  const [showEditHistory, setShowEditHistory] = useState(false);
  // 本地屏蔽折叠：被屏蔽作者默认折叠为一条提示，点开可看原文
  const [unfolded, setUnfolded] = useState(false);
  const [blockSig, setBlockSig] = useState(() => followCheck.getBlocked().size);
  useEffect(
    () =>
      followCheck.subscribe(() => {
        setBlockSig(followCheck.getBlocked().size);
      }),
    []
  );
  const blockedAuthor = followCheck.isBlocked(w.user_id);
  const blockedRt = followCheck.isBlocked(w.retweeted_user_id);
  const folded = (blockedAuthor || blockedRt) && !unfolded;
  const foldedName = blockedAuthor ? w.user_name : w.retweeted_user || "";

  const mainParsed = stripResidualTruncateTail(w.text);
  const isMainLong = Boolean(w.is_long) || mainParsed.hadTail;
  const rtParsed = w.retweeted_text ? stripResidualTruncateTail(w.retweeted_text) : null;
  const isRtLong = Boolean(w.retweeted_is_long) || Boolean(rtParsed?.hadTail);

  useEffect(() => {
    setExpanded(false);
    setFullText(null);
    setLoadingFull(false);
    setRtExpanded(false);
    setRtFullText(null);
    setLoadingRtFull(false);
    setShowEditHistory(false);
  }, [w.id]);

  useEffect(() => {
    if (initialCommentsExpanded && comments.length === 0) {
      setLoadingComments(true);
      api
        .getComments(w.id)
        .then(setComments)
        .catch((e) => onToast(`加载评论失败：${e}`))
        .finally(() => setLoadingComments(false));
    }
  }, [initialCommentsExpanded, w.id]);

  async function expandFull() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (fullText) {
      setExpanded(true);
      return;
    }
    setLoadingFull(true);
    try {
      const t = await api.getFullText(w.id);
      setFullText(t);
      setExpanded(true);
    } catch (e) {
      onToast(`获取全文失败：${e}`);
    } finally {
      setLoadingFull(false);
    }
  }

  async function expandRetweetedFull() {
    if (rtExpanded) {
      setRtExpanded(false);
      return;
    }
    if (rtFullText) {
      setRtExpanded(true);
      return;
    }
    setLoadingRtFull(true);
    try {
      const t = await api.getRetweetedFullText(w.id, w.retweeted_id);
      setRtFullText(t);
      setRtExpanded(true);
    } catch (e) {
      onToast(`获取原微博全文失败：${e}`);
    } finally {
      setLoadingRtFull(false);
    }
  }

  async function toggleComments() {
    const next = !showComments;
    setShowComments(next);
    if (next && comments.length === 0) {
      setLoadingComments(true);
      try {
        const list = await api.getComments(w.id);
        setComments(list);
      } catch (e) {
        onToast(`加载评论失败：${e}`);
      } finally {
        setLoadingComments(false);
      }
    }
  }

  async function submitComment() {
    const text = commentDraft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await api.commentWeibo(w.id, text);
      setCommentDraft("");
      setCommentBonus((n) => n + 1);
      onToast("评论已发送～");
      const list = await api.getComments(w.id);
      setComments(list);
    } catch (e) {
      onToast(`评论失败：${e}`);
    } finally {
      setSending(false);
    }
  }

  async function like() {
    try {
      await api.likeWeibo(w.id);
      setLiked(true);
      setLikeBonus(1);
      onToast("点赞成功 ❤️");
    } catch (e) {
      onToast(String(e));
    }
  }

  async function toggleFollow() {
    if (!w.user_id) {
      onToast("该微博缺少作者 id，无法直接关注");
      return;
    }
    const next = !following;
    try {
      await api.setFollow(w.user_id, next);
      setFollowing(next);
      onToast(next ? `已关注 @${w.user_name}` : `已取消关注 @${w.user_name}`);
      onFollowChange?.();
    } catch (e) {
      onToast(String(e));
    }
  }

  /** 点头像/昵称进作者主页 */
  function openAuthor() {
    if (w.user_id) onOpenUser?.(w.user_id);
    else if (w.user_name) onOpenUserByName?.(w.user_name);
  }

  /** 点转发块里的原作者 */
  function openRtUser() {
    if (w.retweeted_user_id) onOpenUser?.(w.retweeted_user_id);
    else if (w.retweeted_user) onOpenUserByName?.(w.retweeted_user);
  }

  /** 点评论者 */
  function openCommentUser(c: CommentItem) {
    if (c.user_id) onOpenUser?.(c.user_id);
    else if (c.user_name) onOpenUserByName?.(c.user_name);
  }

  /** 富文本回调（有外部 onUrl 则路由，否则直接系统浏览器打开） */
  const rtHandlers = {
    onUser: (n: string) => onOpenUserByName?.(n),
    onTopic: (t: string) => onOpenTopic?.(t),
    onUrl: (u: string) => {
      if (onUrl) {
        onUrl(u);
      } else {
        api.openExternal(u).catch((e) => onToast(`打开链接失败：${e}`));
      }
    },
  };

  /** 灯箱「查看原动态」动作：优先站内详情浮层（onUrl 路由），否则浏览器打开 */
  function detailAction(targetId?: string | null) {
    return {
      label: "查看原动态",
      onClick: () => {
        const url = `https://weibo.com/detail/${targetId || w.id}`;
        if (onUrl) onUrl(url);
        else api.openExternal(url).catch((e) => onToast(`打开失败：${e}`));
      },
    };
  }

  function handlePicContextMenu(
    e: React.MouseEvent,
    pics: string[],
    idx: number,
    detailId?: string | null
  ) {
    const thumb = pics[idx];
    if (!thumb) return;
    const large = toLargePic(thumb);
    const items: ContextMenuEntry[] = [
      {
        label: "复制图片",
        icon: <IconImage size={13} />,
        onSelect: () => {
          void copyImageToClipboard(large, onToast, large !== thumb ? thumb : null);
        },
      },
      {
        label: "查看大图",
        icon: <IconImage size={13} />,
        disabled: !onOpenLightbox,
        onSelect: () => {
          onOpenLightbox?.(buildGallery(pics, idx, true, detailAction(detailId)));
        },
      },
      { type: "separator" },
      {
        label: "复制图片链接",
        icon: <IconCopy size={13} />,
        onSelect: async () => {
          const ok = await copyPlainText(large);
          onToast(ok ? "已复制图片链接 📋" : "复制失败");
        },
      },
      {
        label: "在浏览器中打开原图",
        icon: <IconExternal size={13} />,
        onSelect: () => {
          api.openExternal(large).catch((err) => onToast(`打开失败：${err}`));
        },
      },
    ];
    showContextMenu(e, items);
  }

  function handleCardContextMenu(e: React.MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if (window.getSelection()?.toString().trim()) return;

    const weiboUrl = `https://weibo.com/detail/${w.id}`;
    const plain = (expanded && fullText ? fullText : stripHtml(w.text)) || "";
    const rtPlain = w.retweeted_text
      ? (rtExpanded && rtFullText ? rtFullText : stripHtml(w.retweeted_text)) || ""
      : "";
    const items: ContextMenuEntry[] = [
      {
        label: "复制正文",
        icon: <IconCopy size={13} />,
        disabled: !plain,
        onSelect: async () => {
          const ok = await copyPlainText(plain);
          onToast(ok ? "已复制正文" : "复制失败");
        },
      },
      ...(rtPlain
        ? [
            {
              label: "复制转发原文",
              icon: <IconCopy size={13} />,
              onSelect: async () => {
                const ok = await copyPlainText(rtPlain);
                onToast(ok ? "已复制转发原文" : "复制失败");
              },
            },
          ]
        : []),
      {
        label: "复制微博链接",
        icon: <IconCopy size={13} />,
        onSelect: async () => {
          const ok = await copyPlainText(weiboUrl);
          onToast(ok ? "已复制微博链接" : "复制失败");
        },
      },
      {
        label: "在浏览器中打开",
        icon: <IconExternal size={13} />,
        onSelect: () => {
          api.openExternal(weiboUrl).catch((err) => onToast(`打开失败：${err}`));
        },
      },
    ];

    if (w.user_id || w.user_name) {
      items.push({ type: "separator" });
      items.push({
        label: `查看 @${w.user_name} 的主页`,
        icon: <IconUser size={13} />,
        onSelect: openAuthor,
      });
      if (w.user_id) {
        const blocked = followCheck.isBlocked(w.user_id);
        items.push({
          label: `查成分 @${w.user_name}`,
          icon: <IconUser size={13} />,
          onSelect: async () => {
            onToast(`正在查 @${w.user_name} 的成分（逐页扫描关注列表，约需几十秒）…`);
            try {
              const rec = await followCheck.checkOnce(w.user_id);
              if (!rec || rec.status === "error") {
                onToast(`查成分失败：${rec?.reason ?? "未知错误"}`);
                return;
              }
              const r = rec.radar;
              const parts: string[] = [`已扫 ${rec.scanned} 位关注`];
              if (r && r.hits.length > 0) {
                parts.push(`分数 ${r.score}（红${r.counts.red}/黄${r.counts.yellow}/灰${r.counts.gray}）`);
                parts.push(
                  r.hits
                    .slice()
                    .sort((a, b) => b.weight - a.weight)
                    .slice(0, 4)
                    .map((h) => h.name)
                    .join("、")
                );
              } else {
                parts.push("未命中信号源");
              }
              const c = rec.concentration;
              const topCats = (c?.categories ?? []).slice(0, 2);
              if (topCats.length > 0) {
                parts.push(
                  `浓度：${topCats.map((x) => `${x.label} ${(x.ratio * 100).toFixed(0)}%`).join(" / ")}`
                );
              }
              if (rec.matches.length > 0) {
                parts.push(`名单命中：${rec.matches.map((m) => m.name).join("、")}`);
              }
              onToast(`@${w.user_name} 查成分：${parts.join(" · ")}`);
            } catch (e) {
              onToast(`查成分失败：${e}`);
            }
          },
        });
        items.push({
          label: blocked ? `取消屏蔽 @${w.user_name}` : `屏蔽 @${w.user_name}（本地折叠）`,
          icon: <IconShield size={13} />,
          onSelect: async () => {
            try {
              await followCheck.setBlocked(w.user_id, blocked ? null : w.user_name);
              onToast(blocked ? `已取消屏蔽 @${w.user_name}` : `已屏蔽 @${w.user_name}，相关卡片将折叠`);
            } catch (err) {
              onToast(`操作失败：${err}`);
            }
          },
        });
      }
    }

    if (w.pics.length > 0 && onOpenLightbox) {
      items.push({
        label: `预览配图 (${w.pics.length})`,
        icon: <IconImage size={13} />,
        onSelect: () => onOpenLightbox(buildGallery(w.pics, 0, true, detailAction(w.id))),
      });
    }

    showContextMenu(e, items);
  }

  if (folded) {
    return (
      <article
        className="weibo card blocked-card"
        data-block-sig={blockSig}
        onContextMenu={handleCardContextMenu}
      >
        <button
          type="button"
          className="blocked-fold-bar"
          onClick={() => setUnfolded(true)}
          title="点击展开原文"
        >
          <IconShield size={13} />
          <span>
            已屏蔽 @{foldedName} · {blockedAuthor ? "作者" : "转发作者"}已加入本地屏蔽名单
          </span>
          <span className="blocked-fold-expand">点击展开原文</span>
        </button>
      </article>
    );
  }

  return (
    <article className="weibo card" data-block-sig={blockSig} onContextMenu={handleCardContextMenu}>
      {(blockedAuthor || blockedRt) && (
        <div className="blocked-notice">
          <IconShield size={12} />
          <span>包含已屏蔽用户 @{foldedName} · 已临时展开</span>
          <button type="button" className="blocked-unblock-btn" onClick={() => setUnfolded(false)}>
            重新折叠
          </button>
          {blockedAuthor && w.user_id && (
            <button
              type="button"
              className="blocked-unblock-btn"
              onClick={async () => {
                await followCheck.setBlocked(w.user_id, null);
                onToast(`已取消屏蔽 @${w.user_name}`);
              }}
            >
              取消屏蔽
            </button>
          )}
        </div>
      )}
      <div className="weibo-head">
        <img
          className="avatar clickable"
          src={imgProxy(w.avatar || DEFAULT_AVATAR)}
          alt=""
          referrerPolicy="no-referrer"
          title={`查看 @${w.user_name} 的主页`}
          onClick={openAuthor}
          onError={(e) => {
            const img = e.currentTarget;
            if (img.dataset.fbk) return;
            img.dataset.fbk = "1";
            img.src = imgProxy(DEFAULT_AVATAR);
          }}
        />
        <div className="weibo-head-info">
          <div className="uname-row">
            <span
              className="uname clickable"
              onClick={openAuthor}
              onMouseEnter={() => {
                // 手动模式（自动检测关闭）：悬停用户名才触发检查；已关注作者豁免
                if (w.user_id && !followCheck.isAuto()) {
                  followCheck.ensureCheck(w.user_id, { following });
                }
              }}
            >
              {w.user_name}
            </span>
            {w.user_id && (
              <FollowBadge uid={w.user_id} name={w.user_name} following={following} />
            )}
            {w.user_id && (
              <button
                className={`follow-btn ${following ? "following" : ""}`}
                onClick={toggleFollow}
                title={following ? "取消关注" : "关注"}
              >
                {following ? "已关注" : "+ 关注"}
              </button>
            )}
          </div>
          <div className="time">{prettyTime(w.created_at)}</div>
        </div>
      </div>
      {w.deleted_snapshot && (
        <div className="snapshot-banner" title="原微博已被删除或转为仅自己可见，下方为本地防秒删快照">
          <IconShield size={12} />
          <span>原微博已删 · 本地快照</span>
        </div>
      )}
      {w.edit_history && w.edit_history.length > 0 && (
        <div className="edit-history-wrap">
          <button
            type="button"
            className={`edit-history-banner ${showEditHistory ? "expanded" : ""}`}
            onClick={() => setShowEditHistory((v) => !v)}
            title={`作者修改过 ${w.edit_history.length} 次，点击展开对比历史版本`}
          >
            <IconHistory size={12} />
            <span>
              原文已编辑 {w.edit_history.length} 次 ·{" "}
              {showEditHistory ? "收起历史 ↑" : "展开对比历史版本 ↓"}
            </span>
          </button>
          {showEditHistory && (
            <div className="edit-history-panel">
              {w.edit_history.map((ver, idx) => (
                <div key={`${ver.captured_at}-${idx}`} className="edit-history-item">
                  <div className="edit-history-meta">
                    <span>旧版本 #{idx + 1}</span>
                    <span>捕获于 {prettyTime(String(ver.captured_at))}</span>
                  </div>
                  <div className="edit-history-text">
                    <RichText html={ver.text} {...rtHandlers} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {expanded && fullText ? (
        <div className="weibo-text full-text">
          <RichText html={fullText} {...rtHandlers} />
        </div>
      ) : (
        <div className="weibo-text">
          <RichText
            html={mainParsed.clean}
            {...rtHandlers}
            onExpandFull={isMainLong ? expandFull : undefined}
          />
          {isMainLong && (
            <button
              type="button"
              className="inline-expand-btn"
              onClick={(e) => {
                e.stopPropagation();
                expandFull();
              }}
              disabled={loadingFull}
            >
              {loadingFull ? " …加载中" : " …全文"}
            </button>
          )}
        </div>
      )}
      {isMainLong && (
        <button
          type="button"
          className="full-text-btn"
          onClick={expandFull}
          disabled={loadingFull}
        >
          {loadingFull
            ? "全文加载中…"
            : expanded
              ? "收起 ↑"
              : "展开全文 ↓"}
        </button>
      )}
      {w.retweeted_text && rtParsed && (
        <blockquote>
          <b className="rt-link rt-user" onClick={openRtUser}>
            @{w.retweeted_user}
          </b>
          {w.retweeted_user_id && (
            <FollowBadge uid={w.retweeted_user_id} name={w.retweeted_user ?? undefined} />
          )}
          {rtExpanded && rtFullText ? (
            <div className="rt-text full-text">
              <RichText html={rtFullText} {...rtHandlers} />
            </div>
          ) : (
            <div className="rt-text">
              <RichText
                html={rtParsed.clean}
                {...rtHandlers}
                onExpandFull={isRtLong ? expandRetweetedFull : undefined}
              />
              {isRtLong && (
                <button
                  type="button"
                  className="inline-expand-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    expandRetweetedFull();
                  }}
                  disabled={loadingRtFull}
                >
                  {loadingRtFull ? " …加载中" : " …全文"}
                </button>
              )}
            </div>
          )}
          {isRtLong && (
            <button
              type="button"
              className="full-text-btn rt-full-text-btn"
              onClick={expandRetweetedFull}
              disabled={loadingRtFull}
            >
              {loadingRtFull
                ? "全文加载中…"
                : rtExpanded
                  ? "收起 ↑"
                  : "展开全文 ↓"}
            </button>
          )}
          {w.retweeted_pics && w.retweeted_pics.length > 0 && (
            <PicGrid
              pics={w.retweeted_pics}
              onPreview={(idx) =>
                onOpenLightbox?.(
                  buildGallery(w.retweeted_pics!, idx, true, detailAction(w.retweeted_id))
                )
              }
              onContextMenuPic={(e, idx) =>
                handlePicContextMenu(e, w.retweeted_pics!, idx, w.retweeted_id)
              }
            />
          )}
          {w.retweeted_video_url && (
            <VideoPlayer url={w.retweeted_video_url} cover={w.retweeted_video_cover} />
          )}
        </blockquote>
      )}
      {w.pics.length > 0 && (
        <PicGrid
          pics={w.pics}
          onPreview={(idx) =>
            onOpenLightbox?.(buildGallery(w.pics, idx, true, detailAction(w.id)))
          }
          onContextMenuPic={(e, idx) => handlePicContextMenu(e, w.pics, idx, w.id)}
        />
      )}
      {w.video_url && (
        <VideoPlayer url={w.video_url} cover={w.video_cover} />
      )}
      <div className="weibo-foot">
        <button className={liked ? "liked" : ""} onClick={like} title="点赞">
          <IconHeart size={14} filled={liked} />
          <span>{w.attitudes + likeBonus}</span>
        </button>
        <button onClick={toggleComments} title="评论">
          <IconComment size={14} />
          <span>
            {w.comments + commentBonus}
            {showComments ? " 收起" : ""}
          </span>
        </button>
        <span className="foot-count" title="转发数">
          <IconRepost size={14} />
          <span>{w.reposts}</span>
        </span>
        <span className="foot-count-spacer" />
      </div>

      {showComments && (
        <div className="comment-area">
          {loadingComments && <div className="hint-center">评论加载中…</div>}
          {!loadingComments && comments.length === 0 && (
            <div className="hint-center">还没有评论，来抢沙发喵～</div>
          )}
          {comments.map((c) => (
            <div key={c.id} className="comment-row">
              <img
                className="comment-avatar clickable"
                src={imgProxy(c.avatar || DEFAULT_AVATAR)}
                alt=""
                referrerPolicy="no-referrer"
                onClick={() => openCommentUser(c)}
                onError={(e) => {
                  const img = e.currentTarget;
                  if (img.dataset.fbk) return;
                  img.dataset.fbk = "1";
                  img.src = imgProxy(DEFAULT_AVATAR);
                }}
              />
              <div className="comment-body">
                <div className="comment-meta">
                  <b className="rt-link rt-user" onClick={() => openCommentUser(c)}>
                    {c.user_name}
                  </b>
                  <span className="comment-time">{prettyTime(c.created_at)}</span>
                  {c.likes > 0 && <span>👍 {c.likes}</span>}
                </div>
                <div className="comment-text">
                  <RichText html={c.text} {...rtHandlers} />
                </div>
              </div>
            </div>
          ))}
          <div className="comment-input-row">
            <input
              type="text"
              placeholder={`回复 @${w.user_name}…`}
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitComment();
                }
              }}
            />
            <button className="primary" disabled={sending || !commentDraft.trim()} onClick={submitComment}>
              {sending ? "发送中…" : "回复"}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}