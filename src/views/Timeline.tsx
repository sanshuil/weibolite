import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconCompose, IconRefresh } from "../components/Icons";
import JikePostCard from "../components/JikePostCard";
import type { LightboxState } from "../components/Lightbox";
import ViewToolbar from "../components/ViewToolbar";
import WeiboCard from "../components/WeiboCard";
import { TopicFeedView } from "./TopicFeedView";
import { api, sortByTimeDesc, weiboTime } from "../lib/api";
import type { JikePostItem, UnifiedFeedItem, WeiboItem } from "../lib/types";

type FeedSource = "all" | "weibo" | "jike" | "mentions";

interface Props {
  onToast: (msg: string) => void;
  onOpenUser?: (uid: string) => void;
  onOpenUserByName?: (name: string) => void;
  onOpenTopic?: (topic: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
  /** 外部刷新触发序号（⌘R 或更新配置/关注状态后） */
  reloadSeq?: number;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenCompose?: () => void;
}

export default function Timeline({
  onToast,
  onOpenUser,
  onOpenUserByName,
  onOpenTopic,
  onOpenUrl,
  onOpenLightbox,
  reloadSeq = 0,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenCompose,
}: Props) {
  const [feedSource, setFeedSource] = useState<FeedSource>("all");

  // 微博数据
  const [weiboItems, setWeiboItems] = useState<WeiboItem[]>([]);
  const [weiboNextPage, setWeiboNextPage] = useState<string>("2");
  const [weiboHasMore, setWeiboHasMore] = useState<boolean>(true);

  // 即刻数据
  const [jikeItems, setJikeItems] = useState<JikePostItem[]>([]);
  const [jikeNextKey, setJikeNextKey] = useState<string | null>(null);
  const [jikeHasMore, setJikeHasMore] = useState<boolean>(true);

  // 提及数据
  const [mentionsItems, setMentionsItems] = useState<WeiboItem[]>([]);

  // 即刻圈子浮层
  const [jikeTopicOverlay, setJikeTopicOverlay] = useState<{
    topicId: string;
    topicName: string;
  } | null>(null);

  // 加载与错误状态
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const scrollToTop = useCallback(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  /** 加载微博首页数据 */
  async function fetchWeiboInitial(): Promise<WeiboItem[]> {
    const page = await api.getTimeline(1);
    setWeiboItems(page.items);
    setWeiboNextPage(page.next_page || "");
    setWeiboHasMore(Boolean(page.next_page));
    return page.items;
  }

  /** 加载即刻关注动态首页 */
  async function fetchJikeInitial(): Promise<JikePostItem[]> {
    const page = await api.jikeGetFollowingFeed(null);
    setJikeItems(page.items);
    setJikeNextKey(page.load_more_key || null);
    setJikeHasMore(Boolean(page.load_more_key));
    return page.items;
  }

  /** 加载 @我 微博 */
  async function fetchMentionsInitial(): Promise<WeiboItem[]> {
    const list = await api.getMentions();
    setMentionsItems(sortByTimeDesc(list));
    return list;
  }

  /** 统一刷新当前流 */
  const loadFeed = useCallback(
    async (source = feedSource) => {
      setLoading(true);
      setError(null);
      try {
        if (source === "all") {
          const results = await Promise.allSettled([
            fetchWeiboInitial(),
            fetchJikeInitial(),
          ]);
          const weiboRes = results[0];
          const jikeRes = results[1];

          if (weiboRes.status === "rejected" && jikeRes.status === "rejected") {
            setError(`微博与即刻加载均失败: ${weiboRes.reason}`);
          } else if (weiboRes.status === "rejected") {
            onToast(`微博流同步失败: ${weiboRes.reason}`);
          } else if (jikeRes.status === "rejected") {
            onToast("即刻流未就绪，已展示微博内容");
          }
        } else if (source === "weibo") {
          await fetchWeiboInitial();
        } else if (source === "jike") {
          await fetchJikeInitial();
        } else if (source === "mentions") {
          await fetchMentionsInitial();
        }
      } catch (e) {
        setError(String(e));
      } finally {
        setLoading(false);
      }
    },
    [feedSource, onToast]
  );

  // 初始加载、模式切换及外部配置/关注刷新
  useEffect(() => {
    loadFeed(feedSource);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedSource, reloadSeq]);

  /** 瀑布流：加载更多 */
  const loadMore = useCallback(async () => {
    if (loading || loadingMore) return;

    if (feedSource === "all") {
      if (!weiboHasMore && !jikeHasMore) return;
      setLoadingMore(true);
      try {
        const tasks: Promise<unknown>[] = [];
        if (weiboHasMore && weiboNextPage) {
          tasks.push(
            api.getTimeline(Number(weiboNextPage)).then((page) => {
              setWeiboItems((prev) => {
                const seen = new Set(prev.map((i) => i.id));
                return [...prev, ...page.items.filter((i) => !seen.has(i.id))];
              });
              setWeiboNextPage(page.next_page || "");
              setWeiboHasMore(Boolean(page.next_page));
            })
          );
        }
        if (jikeHasMore && jikeNextKey) {
          tasks.push(
            api.jikeGetFollowingFeed(jikeNextKey).then((res) => {
              setJikeItems((prev) => {
                const seen = new Set(prev.map((i) => i.id));
                return [...prev, ...res.items.filter((i) => !seen.has(i.id))];
              });
              setJikeNextKey(res.load_more_key || null);
              setJikeHasMore(Boolean(res.load_more_key));
            })
          );
        }
        await Promise.allSettled(tasks);
      } catch (e) {
        onToast(`加载更多失败: ${e}`);
      } finally {
        setLoadingMore(false);
      }
    } else if (feedSource === "weibo") {
      if (!weiboHasMore || !weiboNextPage) return;
      setLoadingMore(true);
      try {
        const page = await api.getTimeline(Number(weiboNextPage));
        setWeiboItems((prev) => {
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...page.items.filter((i) => !seen.has(i.id))];
        });
        setWeiboNextPage(page.next_page || "");
        setWeiboHasMore(Boolean(page.next_page));
      } catch (e) {
        onToast(`加载更多失败: ${e}`);
      } finally {
        setLoadingMore(false);
      }
    } else if (feedSource === "jike") {
      if (!jikeHasMore || !jikeNextKey) return;
      setLoadingMore(true);
      try {
        const res = await api.jikeGetFollowingFeed(jikeNextKey);
        setJikeItems((prev) => {
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...res.items.filter((i) => !seen.has(i.id))];
        });
        setJikeNextKey(res.load_more_key || null);
        setJikeHasMore(Boolean(res.load_more_key));
      } catch (e) {
        onToast(`加载更多失败: ${e}`);
      } finally {
        setLoadingMore(false);
      }
    }
  }, [
    loading,
    loadingMore,
    feedSource,
    weiboHasMore,
    weiboNextPage,
    jikeHasMore,
    jikeNextKey,
    onToast,
  ]);

  // 滚动到底部自动加载更多
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadMore();
        }
      },
      { rootMargin: "350px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore]);

  /** 计算当前待渲染的时间线项目列表 */
  const displayItems = useMemo<UnifiedFeedItem[]>(() => {
    const validJikeItems = jikeItems.filter(
      (j) =>
        (j.content && j.content.trim().length > 0) ||
        j.pictures.length > 0 ||
        j.video_url ||
        j.video_cover ||
        j.target
    );

    if (feedSource === "all") {
      const weiboMapped: UnifiedFeedItem[] = weiboItems.map((w) => ({
        kind: "weibo",
        data: w,
        sortTime: weiboTime(w.created_at),
      }));
      const jikeMapped: UnifiedFeedItem[] = validJikeItems.map((j) => ({
        kind: "jike",
        data: j,
        sortTime: weiboTime(j.created_at),
      }));
      return [...weiboMapped, ...jikeMapped].sort((a, b) => b.sortTime - a.sortTime);
    }

    if (feedSource === "weibo") {
      return weiboItems.map((w) => ({
        kind: "weibo",
        data: w,
        sortTime: weiboTime(w.created_at),
      }));
    }

    if (feedSource === "jike") {
      return validJikeItems.map((j) => ({
        kind: "jike",
        data: j,
        sortTime: weiboTime(j.created_at),
      }));
    }

    if (feedSource === "mentions") {
      return mentionsItems.map((w) => ({
        kind: "weibo",
        data: w,
        sortTime: weiboTime(w.created_at),
      }));
    }

    return [];
  }, [feedSource, weiboItems, jikeItems, mentionsItems]);

  const hasMoreCurrent =
    feedSource === "all"
      ? weiboHasMore || jikeHasMore
      : feedSource === "weibo"
      ? weiboHasMore
      : feedSource === "jike"
      ? jikeHasMore
      : false;

  return (
    <div className="view-shell">
      <ViewToolbar
        title="时间线"
        subtitle={displayItems.length > 0 ? `${displayItems.length} 条` : undefined}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onTitleClick={scrollToTop}
        center={
          <div className="mac-segmented" role="tablist" aria-label="时间线来源">
            <button
              type="button"
              role="tab"
              aria-selected={feedSource === "all"}
              className={feedSource === "all" ? "active" : ""}
              onClick={() => setFeedSource("all")}
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={feedSource === "weibo"}
              className={feedSource === "weibo" ? "active" : ""}
              onClick={() => setFeedSource("weibo")}
            >
              微博
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={feedSource === "jike"}
              className={feedSource === "jike" ? "active" : ""}
              onClick={() => setFeedSource("jike")}
            >
              即刻
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={feedSource === "mentions"}
              className={feedSource === "mentions" ? "active" : ""}
              onClick={() => setFeedSource("mentions")}
            >
              @我
            </button>
          </div>
        }
        right={
          <>
            {onOpenCompose && (
              <button
                type="button"
                className="toolbar-icon-btn"
                onClick={onOpenCompose}
                title="发动态 (⌘N)"
              >
                <IconCompose size={16} />
              </button>
            )}
            <button
              type="button"
              className={`toolbar-icon-btn ${loading ? "spinning" : ""}`}
              onClick={() => loadFeed(feedSource)}
              disabled={loading}
              title="刷新时间线 (⌘R)"
            >
              <IconRefresh size={15} />
            </button>
          </>
        }
      />

      <div className="view-scroll" ref={scrollContainerRef}>
        <div className="timeline">
          {/* 错误提示 */}
          {error && (
            <div className="error card">
              <span className="error-text">{error}</span>
              <button
                className="retry-btn"
                onClick={() => loadFeed(feedSource)}
                disabled={loading}
              >
                重试
              </button>
            </div>
          )}

          {/* 骨架屏 */}
          {loading && displayItems.length === 0 && (
            <div className="skeleton-list">
              {[1, 2, 3].map((i) => (
                <div key={i} className="weibo-card skeleton card">
                  <div className="skeleton-head">
                    <div className="skeleton-avatar shimmer" />
                    <div className="skeleton-meta">
                      <div className="skeleton-line shimmer short" />
                      <div className="skeleton-line shimmer tiny" />
                    </div>
                  </div>
                  <div className="skeleton-body">
                    <div className="skeleton-line shimmer" />
                    <div className="skeleton-line shimmer med" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 空状态 */}
          {!loading && !error && displayItems.length === 0 && (
            <div className="empty">
              {feedSource === "mentions"
                ? "还没有人 @主人 哦～"
                : feedSource === "jike"
                ? "还没有即刻动态哦～请确认即刻已登录"
                : "还没有时间线内容哦～去设置确认账号登录状态吧"}
            </div>
          )}

          {/* 混合/单平台条目渲染列表 */}
          <div className="feed-items-list">
            {displayItems.map((item) => {
              if (item.kind === "weibo") {
                const w = item.data;
                return (
                  <div key={`weibo-${w.id}`} className="unified-card-wrapper">
                    {feedSource === "all" && (
                      <span className="unified-platform-tag weibo">微博</span>
                    )}
                    <WeiboCard
                      w={w}
                      onToast={onToast}
                      onOpenUser={onOpenUser}
                      onOpenUserByName={onOpenUserByName}
                      onOpenTopic={onOpenTopic}
                      onUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                    />
                  </div>
                );
              }

              if (item.kind === "jike") {
                const p = item.data;
                return (
                  <div key={`jike-${p.id}`} className="unified-card-wrapper">
                    {feedSource === "all" && (
                      <span className="unified-platform-tag jike">即刻</span>
                    )}
                    <JikePostCard
                      p={p}
                      onToast={onToast}
                      onOpenUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                      onOpenTopic={(tid, tname) =>
                        setJikeTopicOverlay({ topicId: tid, topicName: tname })
                      }
                    />
                  </div>
                );
              }

              return null;
            })}
          </div>

          {/* 瀑布流哨兵 */}
          <div ref={sentinelRef} className="load-more-sentinel">
            {loadingMore && <span className="hint-center">正在加载更多动态…</span>}
            {!loadingMore && !hasMoreCurrent && displayItems.length > 0 && (
              <span className="hint-center">已浏览全部动态</span>
            )}
          </div>
        </div>
      </div>

      {/* 即刻圈子浮层 */}
      {jikeTopicOverlay && (
        <TopicFeedView
          topicId={jikeTopicOverlay.topicId}
          topicName={jikeTopicOverlay.topicName}
          onToast={onToast}
          onClose={() => setJikeTopicOverlay(null)}
          onOpenUrl={onOpenUrl}
          onOpenLightbox={onOpenLightbox}
          onOpenTopic={(tid, tname) =>
            setJikeTopicOverlay({ topicId: tid, topicName: tname })
          }
        />
      )}
    </div>
  );
}
