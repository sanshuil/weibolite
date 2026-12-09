// 即刻圈子（话题）视图：搜索圈子 + 圈内动态流（精选 / 广场）
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { JikePostItem, JikeTopic } from "../lib/types";
import { IconChevronLeft, IconSearch, IconTag } from "../components/Icons";
import type { LightboxState } from "../components/Lightbox";
import JikePostCard from "../components/JikePostCard";

/** 订阅数格式化：393221 → 39.3万 */
function subCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

/** 圈子动态浮层：给定 topicId 展示圈内动态 */
export function TopicFeedView({
  topicId,
  topicName,
  onToast,
  onClose,
  onOpenUrl,
  onOpenLightbox,
  onOpenTopic,
}: {
  topicId: string;
  topicName: string;
  onToast: (msg: string) => void;
  onClose: () => void;
  onOpenUrl?: (url: string) => void;
  onPreviewImage?: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
  onOpenTopic?: (topicId: string, topicName: string) => void;
}) {
  const [tab, setTab] = useState<"selected" | "square">("selected");
  const [items, setItems] = useState<JikePostItem[]>([]);
  const [nextKey, setNextKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // 切圈 / 换 Tab 时重置
  useEffect(() => {
    setItems([]);
    setNextKey(null);
    setLoading(true);
    let alive = true;
    (async () => {
      try {
        const page = await api.jikeTopicFeed(topicId, tab, null);
        if (!alive) return;
        setItems(page.items);
        setNextKey(page.load_more_key || null);
      } catch (e) {
        if (alive) onToast(`加载圈子动态失败: ${e}`);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicId, tab]);

  // 加载更多
  const loadMore = useCallback(async () => {
    if (!nextKey || loadingMore || loading) return;
    setLoadingMore(true);
    try {
      const page = await api.jikeTopicFeed(topicId, tab, nextKey);
      setItems((prev) => [...prev, ...page.items]);
      setNextKey(page.load_more_key || null);
    } catch (e) {
      onToast(`加载更多失败: ${e}`);
    } finally {
      setLoadingMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextKey, loadingMore, loading, topicId, tab]);

  // 滚动到底自动翻页
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const ob = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore();
      },
      { rootMargin: "400px" }
    );
    ob.observe(el);
    return () => ob.disconnect();
  }, [loadMore]);

  // Esc 关闭圈子浮层（冒泡阶段，确保灯箱打开时先关灯箱）
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="profile-view mac-sheet-overlay" onClick={onClose}>
      <div className="profile-panel topic-feed-panel" onClick={(e) => e.stopPropagation()}>
        <div className="topic-feed-head" data-tauri-drag-region>
          <button className="back-btn" onClick={onClose} title="返回 (Esc)">
            <IconChevronLeft size={15} />
          </button>
          <div className="topic-feed-title">
            <span className="topic-feed-emoji"><IconTag size={14} /></span>
            <span className="topic-feed-name" title={topicName}>
              {topicName}
            </span>
          </div>
          <div className="mac-segmented mac-segmented-sm topic-feed-tabs">
            <button
              type="button"
              className={tab === "selected" ? "active" : ""}
              onClick={() => setTab("selected")}
            >
              精选
            </button>
            <button
              type="button"
              className={tab === "square" ? "active" : ""}
              onClick={() => setTab("square")}
            >
              广场
            </button>
          </div>
        </div>

        <div className="topic-feed-body">
          {loading && (
            <div className="skeleton-list">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton-card shimmer" />
              ))}
            </div>
          )}

          {!loading && items.length === 0 && (
            <div className="hint-center">这个圈子暂时还没有动态哦～</div>
          )}

          {items.map((p) => (
            <Fragment key={p.id}>
              <JikePostCard
                p={p}
                onToast={onToast}
                onOpenUrl={onOpenUrl}
                onOpenLightbox={onOpenLightbox}
                onOpenTopic={onOpenTopic}
              />
            </Fragment>
          ))}

          {!loading && nextKey && (
            <div className="jike-comments-more">
              <button
                className="jike-load-more-btn"
                onClick={loadMore}
                disabled={loadingMore}
              >
                {loadingMore ? "加载中…" : "加载更多动态 ↓"}
              </button>
            </div>
          )}
          <div ref={sentinelRef} />
        </div>
      </div>
    </div>
  );
}

/** 圈子搜索浮层 */
export function TopicSearchView({
  onToast,
  onClose,
  onOpenTopic,
  onOpenUrl,
}: {
  onToast: (msg: string) => void;
  onClose: () => void;
  onOpenTopic: (topicId: string, topicName: string) => void;
  onOpenUrl?: (url: string) => void;
  onPreviewImage?: (url: string) => void;
}) {
  const [keywords, setKeywords] = useState("");
  const [topics, setTopics] = useState<JikeTopic[]>([]);
  const [nextKey, setNextKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  async function doSearch(kw?: string) {
    const word = (kw ?? keywords).trim();
    if (!word || loading) return;
    setKeywords(word);
    setLoading(true);
    setSearched(true);
    try {
      const page = await api.jikeTopicSearch(word, null);
      setTopics(page.topics);
      setNextKey(page.load_more_key || null);
    } catch (e) {
      onToast(`搜索圈子失败: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function loadMore() {
    if (!nextKey || loading) return;
    setLoading(true);
    try {
      const page = await api.jikeTopicSearch(keywords, nextKey);
      setTopics((prev) => [...prev, ...page.topics]);
      setNextKey(page.load_more_key || null);
    } catch (e) {
      onToast(`加载更多圈子失败: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="profile-view mac-sheet-overlay" onClick={onClose}>
      <div className="profile-panel topic-feed-panel" onClick={(e) => e.stopPropagation()}>
        <div className="topic-feed-head" data-tauri-drag-region>
          <button className="back-btn" onClick={onClose} title="返回 (Esc)">
            <IconChevronLeft size={15} />
          </button>
          <div className="topic-feed-title">
            <span className="topic-feed-emoji"><IconSearch size={14} /></span>
            <span className="topic-feed-name">找圈子</span>
          </div>
        </div>

        <div className="topic-search-bar">
          <input
            type="text"
            placeholder="输入关键词，如「程序员」「AI」「开源」…"
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                doSearch();
              }
            }}
            autoFocus
          />
          <button className="primary" onClick={() => doSearch()} disabled={loading}>
            {loading ? "…" : "搜索"}
          </button>
        </div>

        <div className="topic-feed-body">
          {!searched && !loading && (
            <div className="hint-center">
              搜一个关键词看看有哪些有趣的圈子吧 ⚡️
              <div className="topic-search-examples">
                {["程序员", "AI", "开源", "独立开发"].map((w) => (
                  <button
                    key={w}
                    className="topic-example-chip"
                    onClick={() => doSearch(w)}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
          )}

          {searched && !loading && topics.length === 0 && (
            <div className="hint-center">没有找到相关圈子，换个关键词试试喵～</div>
          )}

          {topics.map((t) => (
            <div
              key={t.id}
              className="topic-result-card clickable"
              onClick={() => onOpenTopic(t.id, t.content)}
            >
              {t.thumbnail_url ? (
                <img
                  src={t.thumbnail_url}
                  alt=""
                  className="topic-result-thumb"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = "none";
                  }}
                />
              ) : (
                <div className="topic-result-thumb topic-thumb-fallback">🏷️</div>
              )}
              <div className="topic-result-info">
                <div className="topic-result-name">{t.content}</div>
                {t.brief_intro && (
                  <div className="topic-result-desc">{t.brief_intro}</div>
                )}
                <div className="topic-result-meta">
                  <span className="topic-result-subs">👥 {subCount(t.subscribers_count)} 订阅</span>
                  <a
                    className="topic-result-link"
                    href={`https://web.okjike.com/topic/${t.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onOpenUrl?.(`https://web.okjike.com/topic/${t.id}`);
                    }}
                  >
                    网页版 ↗
                  </a>
                </div>
              </div>
            </div>
          ))}

          {nextKey && (
            <div className="jike-comments-more">
              <button className="jike-load-more-btn" onClick={loadMore} disabled={loading}>
                {loading ? "加载中…" : "加载更多圈子 ↓"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
