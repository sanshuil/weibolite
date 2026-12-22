import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { JikePostItem } from "../lib/types";
import { IconChevronLeft, IconExternal } from "../components/Icons";
import type { LightboxSetter } from "../components/Lightbox";
import JikePostCard from "../components/JikePostCard";

interface Props {
  id: string;
  /** 已知的帖子类型（ORIGINAL_POST / REPOST），未知时后端会自动尝试两种接口 */
  postType?: string | null;
  onClose: () => void;
  onToast: (msg: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenLightbox?: LightboxSetter;
  onOpenTopic?: (topicId: string, topicName: string) => void;
}

/** 单条即刻动态站内详情浮层（与微博 DetailView 同款交互：Esc / ⌘[ 返回） */
export default function JikeDetailView({
  id,
  postType,
  onClose,
  onToast,
  onOpenUrl,
  onOpenLightbox,
  onOpenTopic,
}: Props) {
  const [item, setItem] = useState<JikePostItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadDetail() {
    setLoading(true);
    setError(null);
    try {
      const data = await api.jikeGetPostDetail(id, postType || null);
      setItem(data);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, postType]);

  // Esc 关闭浮层（冒泡阶段，灯箱打开时优先关灯箱）
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function openInBrowser() {
    const url = item?.post_url || `https://web.okjike.com/originalPost/${id}`;
    api.openExternal(url).catch((e) => onToast(`打开浏览器失败：${e}`));
  }

  return (
    <div className="profile-view detail-view mac-push-overlay">
      <div className="profile-topbar detail-topbar" data-tauri-drag-region>
        <button className="back-btn" onClick={onClose} title="返回 (Esc / ⌘[)">
          <IconChevronLeft size={15} />
          <span>返回</span>
        </button>
        <span className="profile-topname" data-tauri-drag-region>即刻动态</span>
        <div className="detail-actions">
          <button
            className="action-link-btn"
            onClick={openInBrowser}
            title="在系统默认浏览器中打开官方网页"
          >
            <IconExternal size={13} />
            <span>浏览器打开</span>
          </button>
        </div>
      </div>

      <div className="profile-scroll detail-scroll">
        {loading && (
          <div className="skeleton-list" style={{ maxWidth: 720, margin: "0 auto" }}>
            <div className="weibo-card skeleton card">
              <div className="skeleton-head">
                <div className="skeleton-avatar shimmer" />
                <div className="skeleton-meta">
                  <div className="skeleton-line shimmer short" />
                  <div className="skeleton-line shimmer tiny" />
                </div>
              </div>
              <div className="skeleton-body">
                <div className="skeleton-line shimmer" />
                <div className="skeleton-line shimmer" />
                <div className="skeleton-line shimmer med" />
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="error card" style={{ maxWidth: 720, margin: "20px auto" }}>
            <span className="error-text">⚠️ {error}</span>
            <button className="retry-btn" onClick={loadDetail} disabled={loading}>
              重试 ⟳
            </button>
          </div>
        )}

        {!loading && !error && item && (
          <div className="detail-content-wrap">
            <JikePostCard
              p={item}
              onToast={onToast}
              onOpenUrl={onOpenUrl}
              onOpenLightbox={onOpenLightbox}
              onOpenTopic={onOpenTopic}
              initialExpandComments={!item.deleted_snapshot}
            />
          </div>
        )}
      </div>
    </div>
  );
}
