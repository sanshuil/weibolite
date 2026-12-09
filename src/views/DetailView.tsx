import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { WeiboItem } from "../lib/types";
import { IconChevronLeft, IconExternal } from "../components/Icons";
import type { LightboxState } from "../components/Lightbox";
import WeiboCard from "../components/WeiboCard";

interface Props {
  id: string;
  onClose: () => void;
  onToast: (msg: string) => void;
  onOpenUser: (uid: string) => void;
  onOpenUserByName: (name: string) => void;
  onOpenTopic: (topic: string) => void;
  onOpenUrl: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
}

/** 单条微博原生详情浮层（沉浸阅读、大图浏览、评论列表） */
export default function DetailView({
  id,
  onClose,
  onToast,
  onOpenUser,
  onOpenUserByName,
  onOpenTopic,
  onOpenUrl,
  onOpenLightbox,
}: Props) {
  const [item, setItem] = useState<WeiboItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadDetail() {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getWeiboDetail(id);
      setItem(data);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDetail();
  }, [id]);

  // 监听 ESC 键关闭浮层
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function openInBrowser() {
    const targetUrl = item?.id
      ? `https://weibo.com/detail/${item.id}`
      : `https://weibo.com/detail/${id}`;
    api.openExternal(targetUrl).catch((e) => onToast(`打开浏览器失败：${e}`));
  }

  return (
    <div className="profile-view detail-view mac-push-overlay">
      <div className="profile-topbar detail-topbar" data-tauri-drag-region>
        <button className="back-btn" onClick={onClose} title="返回 (Esc / ⌘[)">
          <IconChevronLeft size={15} />
          <span>返回</span>
        </button>
        <span className="profile-topname" data-tauri-drag-region>微博正文</span>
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
            <WeiboCard
              w={item}
              onToast={onToast}
              onOpenUser={onOpenUser}
              onOpenUserByName={onOpenUserByName}
              onOpenTopic={onOpenTopic}
              onUrl={onOpenUrl}
              onOpenLightbox={onOpenLightbox}
              initialCommentsExpanded={!item.deleted_snapshot}
            />
          </div>
        )}
      </div>
    </div>
  );
}
