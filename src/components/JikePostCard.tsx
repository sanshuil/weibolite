import { useEffect, useState } from "react";
import { api, jikeThumb, prettyTime } from "../lib/api";
import { copyImageToClipboard, copyPlainText, showContextMenu } from "../lib/contextMenuBus";
import type { JikeCommentItem, JikePostItem } from "../lib/types";
import type { ContextMenuEntry } from "./ContextMenu";
import {
  IconComment,
  IconCopy,
  IconExternal,
  IconHeart,
  IconImage,
  IconRepost,
  IconTag,
} from "./Icons";
import { buildGallery, type LightboxState } from "./Lightbox";
import GridImage from "./GridImage";
import WeiboEmoji from "./WeiboEmoji";

const DEFAULT_AVATAR =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='50' fill='%233a3a3c'/%3E%3Ccircle cx='50' cy='38' r='18' fill='%238e8e93'/%3E%3Cpath d='M22 82 C22 64 36 58 50 58 C64 58 78 64 78 82 Z' fill='%238e8e93'/%3E%3C/svg%3E";

interface JikeVideoProps {
  video: string | null | undefined;
  cover?: string | null;
  postId?: string;
  postType?: string;
  onToast: (msg: string) => void;
}

/** 即刻视频：签名直链会过期，失败时自动换一条新鲜直链再试一次 */
function JikeVideo({ video, cover, postId, postType, onToast }: JikeVideoProps) {
  const [src, setSrc] = useState(video || "");
  const [reloadKey, setReloadKey] = useState(0);
  const [retried, setRetried] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(video || "");
    setReloadKey(0);
    setRetried(false);
    setFailed(false);
  }, [video]);

  function markExpired() {
    setFailed(true);
    onToast("视频链接已过期，请下拉刷新");
  }

  async function refreshVideo() {
    if (!postId) {
      markExpired();
      return;
    }
    try {
      const fresh = await api.jikeGetVideoUrl(postId, postType || null);
      if (fresh) {
        setSrc(fresh);
        // 直链没变时也要重新挂载 video，否则浏览器不会再次发起请求
        setReloadKey((n) => n + 1);
        setFailed(false);
      } else {
        markExpired();
      }
    } catch {
      markExpired();
    }
  }

  function handleVideoError() {
    if (!postId || retried) {
      // 没有 id/type 或已自动重试过：交给用户下拉刷新，不再无限重试
      markExpired();
      return;
    }
    setRetried(true);
    void refreshVideo();
  }

  return (
    <div className="jike-video-box">
      <video
        key={`${src}-${reloadKey}`}
        controls
        playsInline
        preload="none"
        src={src || undefined}
        poster={cover || undefined}
        ref={(el) => el?.setAttribute("referrerPolicy", "no-referrer")}
        className="jike-video"
        onError={() => void handleVideoError()}
      />
      {failed && (
        <button
          type="button"
          className="video-error-overlay"
          onClick={() => {
            setFailed(false);
            void refreshVideo();
          }}
          title="重新获取视频直链"
        >
          视频链接已过期，点此重试
        </button>
      )}
    </div>
  );
}

interface Props {
  p: JikePostItem;
  onToast: (msg: string) => void;
  onOpenUrl?: (url: string) => void;
  onPreviewImage?: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
  onOpenTopic?: (topicId: string, topicName: string) => void;
  initialExpandComments?: boolean;
}

export default function JikePostCard({
  p,
  onToast,
  onOpenUrl,
  onPreviewImage,
  onOpenLightbox,
  onOpenTopic,
  initialExpandComments = false,
}: Props) {
  // 点赞状态
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(p.like_count);

  // 评论区域状态
  const [showComments, setShowComments] = useState(initialExpandComments);
  const [comments, setComments] = useState<JikeCommentItem[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [loadingMoreComments, setLoadingMoreComments] = useState(false);
  const [commentsNextKey, setCommentsNextKey] = useState<string | null>(null);

  // 评论输入
  const [commentDraft, setCommentDraft] = useState("");
  const [replyTarget, setReplyTarget] = useState<{ id: string; name: string } | null>(null);
  const [submittingComment, setSubmittingComment] = useState(false);

  // 详情浮层默认展开评论时，自动拉取评论列表（否则只会显示「暂无评论」）
  useEffect(() => {
    if (initialExpandComments && comments.length === 0 && !loadingComments) {
      void loadComments();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialExpandComments, p.id]);

  // 切换到别的动态时复位评论、点赞与输入状态，避免组件复用残留旧数据
  useEffect(() => {
    setLiked(false);
    setLikeCount(p.like_count);
    setShowComments(initialExpandComments);
    setComments([]);
    setCommentsNextKey(null);
    setCommentDraft("");
    setReplyTarget(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id]);

  // 切换动态点赞 / 取消点赞
  async function toggleLike() {
    try {
      if (liked) {
        await api.jikeUnlikePost(p.id, p.post_type);
        setLiked(false);
        setLikeCount((prev) => Math.max(0, prev - 1));
        onToast("已取消点赞 ⚡️");
      } else {
        await api.jikeLikePost(p.id, p.post_type);
        setLiked(true);
        setLikeCount((prev) => prev + 1);
        onToast("已点赞即刻动态 ❤️");
      }
    } catch (e) {
      onToast(`操作失败: ${e}`);
    }
  }

  // 展开 / 收起评论
  async function toggleComments() {
    if (!showComments) {
      setShowComments(true);
      if (comments.length === 0) {
        loadComments();
      }
    } else {
      setShowComments(false);
    }
  }

  // 拉取首页评论
  async function loadComments() {
    setLoadingComments(true);
    try {
      const res = await api.jikeGetComments(p.id, p.post_type, null);
      setComments(res.comments);
      setCommentsNextKey(res.load_more_key || null);
    } catch (e) {
      onToast(`加载评论失败: ${e}`);
    } finally {
      setLoadingComments(false);
    }
  }

  // 加载更多评论
  async function loadMoreComments() {
    if (!commentsNextKey || loadingMoreComments || loadingComments) return;
    setLoadingMoreComments(true);
    try {
      const res = await api.jikeGetComments(p.id, p.post_type, commentsNextKey);
      setComments((prev) => [...prev, ...res.comments]);
      setCommentsNextKey(res.load_more_key || null);
    } catch (e) {
      onToast(`加载更多评论失败: ${e}`);
    } finally {
      setLoadingMoreComments(false);
    }
  }

  // 发送评论或回复
  async function submitComment() {
    const text = commentDraft.trim();
    if (!text || submittingComment) return;
    setSubmittingComment(true);
    try {
      await api.jikeAddComment(
        p.id,
        text,
        replyTarget ? replyTarget.id : null,
        p.post_type
      );
      setCommentDraft("");
      setReplyTarget(null);
      onToast("评论已发送～⚡️");
      // 重新加载评论以获取最新列表
      loadComments();
    } catch (e) {
      onToast(`评论失败: ${e}`);
    } finally {
      setSubmittingComment(false);
    }
  }

  // 评论点赞与取消点赞
  async function handleCommentLike(c: JikeCommentItem) {
    try {
      if (c.liked) {
        await api.jikeUnlikeComment(c.id, c.target_type);
        setComments((prev) =>
          prev.map((it) =>
            it.id === c.id
              ? { ...it, liked: false, like_count: Math.max(0, it.like_count - 1) }
              : it
          )
        );
      } else {
        await api.jikeLikeComment(c.id, c.target_type);
        setComments((prev) =>
          prev.map((it) =>
            it.id === c.id
              ? { ...it, liked: true, like_count: it.like_count + 1 }
              : it
          )
        );
      }
    } catch (e) {
      onToast(`操作失败: ${e}`);
    }
  }

  /** 灯箱「查看原动态」动作：打开对应原动态网页 */
  function postAction(postUrl?: string | null) {
    return {
      label: "查看原动态",
      onClick: () => {
        if (!postUrl) return;
        if (onOpenUrl) onOpenUrl(postUrl);
        else api.openExternal(postUrl).catch((e) => onToast(`打开失败：${e}`));
      },
    };
  }

  function handlePicContextMenu(
    e: React.MouseEvent,
    pics: string[],
    idx: number,
    postUrl?: string | null
  ) {
    const url = pics[idx];
    if (!url) return;
    const items: ContextMenuEntry[] = [
      {
        label: "复制图片",
        icon: <IconImage size={13} />,
        onSelect: () => {
          void copyImageToClipboard(url, onToast);
        },
      },
      {
        label: "查看大图",
        icon: <IconImage size={13} />,
        disabled: !onOpenLightbox && !onPreviewImage,
        onSelect: () => {
          if (onOpenLightbox) {
            onOpenLightbox(buildGallery(pics.slice(0, 9), idx, false, postAction(postUrl)));
          } else {
            onPreviewImage?.(url);
          }
        },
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
    ];
    showContextMenu(e, items);
  }

  function handleCardContextMenu(e: React.MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if (window.getSelection()?.toString().trim()) return;

    const items: ContextMenuEntry[] = [
      {
        label: "复制正文",
        icon: <IconCopy size={13} />,
        disabled: !p.content,
        onSelect: async () => {
          const ok = await copyPlainText(p.content);
          onToast(ok ? "已复制正文" : "复制失败");
        },
      },
      {
        label: "复制即刻链接",
        icon: <IconCopy size={13} />,
        disabled: !p.post_url,
        onSelect: async () => {
          const ok = await copyPlainText(p.post_url);
          onToast(ok ? "已复制即刻链接" : "复制失败");
        },
      },
      {
        label: "在浏览器中打开",
        icon: <IconExternal size={13} />,
        disabled: !p.post_url,
        onSelect: () => {
          if (p.post_url) onOpenUrl?.(p.post_url);
        },
      },
    ];

    if (p.topic_id && p.topic_name && onOpenTopic) {
      items.push({ type: "separator" });
      items.push({
        label: `进入圈子「${p.topic_name}」`,
        icon: <IconTag size={13} />,
        onSelect: () => onOpenTopic(p.topic_id!, p.topic_name!),
      });
    }

    if (p.pictures.length > 0 && onOpenLightbox) {
      items.push({
        label: `预览配图 (${p.pictures.length})`,
        icon: <IconImage size={13} />,
        onSelect: () =>
          onOpenLightbox(buildGallery(p.pictures.slice(0, 9), 0, false, postAction(p.post_url))),
      });
    }

    showContextMenu(e, items);
  }

  return (
    <article className="card jike-post-card" onContextMenu={handleCardContextMenu}>
      {p.deleted_snapshot && (
        <div className="jike-deleted-banner">原动态已删除 · 本地快照留底</div>
      )}
      <div className="jike-post-head">
        <img
          src={p.user_avatar || DEFAULT_AVATAR}
          alt=""
          className="jike-post-avatar"
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).src = DEFAULT_AVATAR;
          }}
        />
        <div className="jike-post-meta">
          <div className="jike-post-author-row">
            <span className="jike-post-author">{p.user_name}</span>
            <span className="jike-badge-mini" title="来自即刻">即刻</span>
            {p.topic_name && p.topic_id && (
              <span
                className="jike-post-topic clickable"
                title={`进圈子「${p.topic_name}」`}
                onClick={() => onOpenTopic?.(p.topic_id!, p.topic_name!)}
              >
                <IconTag size={11} />
                <span>{p.topic_name}</span>
              </span>
            )}
            {p.topic_name && !p.topic_id && (
              <span className="jike-post-topic" title={`圈子：${p.topic_name}`}>
                <IconTag size={11} />
                <span>{p.topic_name}</span>
              </span>
            )}
          </div>
          <div className="jike-post-time">{prettyTime(p.created_at)}</div>
        </div>
        <button
          type="button"
          className="jike-link-btn-top"
          onClick={() => onOpenUrl?.(p.post_url)}
          title="在系统浏览器查看原网页"
        >
          <IconExternal size={14} />
        </button>
      </div>

      {p.content && <div className="jike-post-content"><WeiboEmoji text={p.content} /></div>}

      {/* 转发的原动态 */}
      {p.target && (
        <div className="jike-repost-box">
          <div className="jike-repost-user">@{p.target.user_name}</div>
          {p.target.content && (
            <div className="jike-repost-content">{p.target.content}</div>
          )}
          {p.target.pictures.length > 0 && (
            <div className={`jike-pic-grid count-${Math.min(p.target.pictures.length, 9)}`}>
              {p.target.pictures.slice(0, 9).map((pic, idx) => (
                <GridImage
                  key={idx}
                  src={jikeThumb(pic, p.target!.pictures.length === 1 ? 720 : 480)}
                  fallbackSrc={pic}
                  className="jike-pic-item clickable"
                  onClick={() => {
                    if (onOpenLightbox) {
                      onOpenLightbox(
                        buildGallery(
                          p.target!.pictures.slice(0, 9),
                          idx,
                          false,
                          postAction(
                            p.target!.id
                              ? `https://web.okjike.com/originalPost/${p.target!.id}`
                              : p.post_url
                          )
                        )
                      );
                    } else {
                      onPreviewImage?.(pic);
                    }
                  }}
                  onContextMenu={(e) =>
                    handlePicContextMenu(
                      e,
                      p.target!.pictures,
                      idx,
                      p.target!.id
                        ? `https://web.okjike.com/originalPost/${p.target!.id}`
                        : p.post_url
                    )
                  }
                />
              ))}
            </div>
          )}
          {p.target.video_url && (
            <JikeVideo
              video={p.target.video_url}
              cover={p.target.video_cover}
              postId={p.target.id}
              postType="ORIGINAL_POST"
              onToast={onToast}
            />
          )}
        </div>
      )}

      {p.pictures.length > 0 && (
        <div className={`jike-pic-grid count-${Math.min(p.pictures.length, 9)}`}>
          {p.pictures.slice(0, 9).map((pic, idx) => (
            <GridImage
              key={idx}
              src={jikeThumb(pic, p.pictures.length === 1 ? 720 : 480)}
              fallbackSrc={pic}
              className="jike-pic-item clickable"
              onClick={() => {
                if (onOpenLightbox) {
                  onOpenLightbox(
                    buildGallery(p.pictures.slice(0, 9), idx, false, postAction(p.post_url))
                  );
                } else {
                  onPreviewImage?.(pic);
                }
              }}
              onContextMenu={(e) => handlePicContextMenu(e, p.pictures, idx, p.post_url)}
            />
          ))}
        </div>
      )}

      {p.video_url && (
        <JikeVideo
          video={p.video_url}
          cover={p.video_cover}
          postId={p.id}
          postType={p.post_type}
          onToast={onToast}
        />
      )}

      <div className="jike-post-foot">
        <button
          type="button"
          className={`jike-action-btn ${liked ? "active" : ""}`}
          onClick={toggleLike}
          title={liked ? "取消点赞" : "点赞"}
        >
          <IconHeart size={14} filled={liked} />
          <span>{likeCount}</span>
        </button>
        <button
          type="button"
          className={`jike-action-btn ${showComments ? "active" : ""}`}
          onClick={toggleComments}
          title="查看并发表评论"
        >
          <IconComment size={14} />
          <span>
            {p.comment_count}
            {showComments ? " 收起" : ""}
          </span>
        </button>
        <span className="jike-action-stat" title="转发数">
          <IconRepost size={14} />
          <span>{p.repost_count}</span>
        </span>
      </div>

      {/* 评论展示与互动区 */}
      {showComments && (
        <div className="jike-comment-area">
          {/* 输入框与回复提示 */}
          <div className="jike-comment-input-box">
            {replyTarget && (
              <div className="jike-reply-tag">
                <span>回复 @{replyTarget.name}</span>
                <button
                  className="jike-reply-cancel"
                  onClick={() => setReplyTarget(null)}
                  title="取消回复指定用户"
                >
                  ✕
                </button>
              </div>
            )}
            <div className="jike-comment-input-row">
              <input
                type="text"
                placeholder={
                  replyTarget ? `回复 @${replyTarget.name}…` : "发表你的即刻评论…"
                }
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitComment();
                  }
                }}
                disabled={submittingComment}
              />
              <button
                className="primary jike-comment-submit"
                onClick={submitComment}
                disabled={submittingComment || !commentDraft.trim()}
              >
                {submittingComment ? "…" : "发送"}
              </button>
            </div>
          </div>

          {loadingComments && comments.length === 0 && (
            <div className="hint-center">正在加载评论…</div>
          )}

          {!loadingComments && comments.length === 0 && (
            <div className="hint-center">暂无评论，快来抢首评吧 ⚡️</div>
          )}

          <div className="jike-comment-list">
            {comments.map((c) => (
              <div key={c.id} className="jike-comment-item">
                <img
                  src={c.user_avatar || DEFAULT_AVATAR}
                  alt=""
                  className="jike-comment-avatar"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).src = DEFAULT_AVATAR;
                  }}
                />
                <div className="jike-comment-body">
                  <div className="jike-comment-head">
                    <span className="jike-comment-user">{c.user_name}</span>
                    <span className="jike-comment-time">{prettyTime(c.created_at)}</span>
                    <button
                      className={`jike-comment-like-btn ${c.liked ? "liked" : ""}`}
                      onClick={() => handleCommentLike(c)}
                      title={c.liked ? "取消赞" : "赞"}
                    >
                      {c.liked ? "❤️" : "👍"} {c.like_count > 0 ? c.like_count : ""}
                    </button>
                    <button
                      className="jike-comment-reply-btn"
                      onClick={() => {
                        setReplyTarget({ id: c.id, name: c.user_name });
                      }}
                      title="回复此评论"
                    >
                      回复
                    </button>
                  </div>
                  <div className="jike-comment-content">{c.content}</div>

                  {/* 楼中楼精选回复 */}
                  {c.replies.length > 0 && (
                    <div className="jike-replies-sublist">
                      {c.replies.map((r) => (
                        <div key={r.id} className="jike-subreply-item">
                          <span className="jike-subreply-user">{r.user_name}</span>
                          {r.reply_to_user_name && (
                            <span className="jike-subreply-to">
                              {" "}回复 @{r.reply_to_user_name}
                            </span>
                          )}
                          : <span className="jike-subreply-text">{r.content}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {commentsNextKey && (
            <div className="jike-comments-more">
              <button
                className="jike-load-more-btn"
                onClick={loadMoreComments}
                disabled={loadingMoreComments}
              >
                {loadingMoreComments ? "加载中…" : "加载更多评论 ↓"}
              </button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
