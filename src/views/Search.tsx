import { useCallback, useEffect, useRef, useState } from "react";
import {
  IconChevronLeft,
  IconClose,
  IconCompose,
  IconFlame,
  IconRefresh,
  IconSearch,
} from "../components/Icons";
import type { LightboxState } from "../components/Lightbox";
import JikePostCard from "../components/JikePostCard";
import ViewToolbar from "../components/ViewToolbar";
import WeiboCard from "../components/WeiboCard";
import { TopicFeedView } from "./TopicFeedView";
import { api } from "../lib/api";
import type { HotSearchItem, JikePostItem, WeiboItem } from "../lib/types";

interface Props {
  onToast: (msg: string) => void;
  /** 外部点 #话题# 带进来的搜索词（配合 seedSeq 触发） */
  seed?: string;
  seedSeq?: number;
  reloadSeq?: number;
  onOpenUser?: (uid: string) => void;
  onOpenUserByName?: (name: string) => void;
  onOpenTopic?: (topic: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenCompose?: () => void;
}

const DISCOVER_CHANNELS: { id: string; label: string }[] = [
  { id: "hot", label: "微博热门" },
  { id: "jike", label: "即刻推荐" },
  { id: "tech", label: "科技" },
  { id: "finance", label: "财经" },
  { id: "digital", label: "数码" },
  { id: "social", label: "社会" },
  { id: "funny", label: "搞笑" },
];

function formatHotNum(num: number): string {
  if (!num) return "";
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万`;
  return String(num);
}

export default function Search({
  onToast,
  seed,
  seedSeq,
  reloadSeq = 0,
  onOpenUser,
  onOpenUserByName,
  onOpenTopic,
  onOpenUrl,
  onOpenLightbox,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenCompose,
}: Props) {
  const [keyword, setKeyword] = useState("");
  const [items, setItems] = useState<WeiboItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastKw, setLastKw] = useState("");

  // 实时热搜榜
  const [hotList, setHotList] = useState<HotSearchItem[]>([]);
  const [loadingHot, setLoadingHot] = useState(false);
  const [hotExpanded, setHotExpanded] = useState(false);

  // 发现推荐信息流
  const [channel, setChannel] = useState("hot");
  const [discoverItems, setDiscoverItems] = useState<WeiboItem[]>([]);
  const [discoverPage, setDiscoverPage] = useState(1);
  const [jikeRecItems, setJikeRecItems] = useState<JikePostItem[]>([]);
  const [jikeRecNextKey, setJikeRecNextKey] = useState<string | null>(null);
  const [jikeTopicOverlay, setJikeTopicOverlay] = useState<{
    topicId: string;
    topicName: string;
  } | null>(null);

  const [loadingDiscover, setLoadingDiscover] = useState(false);
  const [loadingMoreDiscover, setLoadingMoreDiscover] = useState(false);
  const [discoverDone, setDiscoverDone] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const discoverSentinelRef = useRef<HTMLDivElement>(null);
  const channelReqRef = useRef(0);

  const scrollToTop = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // 响应全局 ⌘F 聚焦搜索框
  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("weibolite:focus-discover-search", onFocusSearch);
    return () =>
      window.removeEventListener("weibolite:focus-discover-search", onFocusSearch);
  }, []);

  const loadHotSearch = useCallback(async () => {
    setLoadingHot(true);
    try {
      const list = await api.getHotSearch();
      setHotList(list);
    } catch {
      // ignore
    } finally {
      setLoadingHot(false);
    }
  }, []);

  const loadDiscover = useCallback(async (cat: string) => {
    const reqId = ++channelReqRef.current;
    setLoadingDiscover(true);
    setDiscoverError(null);
    setDiscoverDone(false);
    try {
      if (cat === "jike") {
        const res = await api.jikeGetRecommendFeed(null);
        if (channelReqRef.current !== reqId) return;
        setJikeRecItems(res.items);
        setJikeRecNextKey(res.load_more_key || null);
        setDiscoverDone(!res.load_more_key);
      } else {
        const list = await api.getDiscoverFeed(cat, 1);
        if (channelReqRef.current !== reqId) return;
        setDiscoverItems(list);
        setDiscoverPage(1);
        setDiscoverDone(list.length === 0);
      }
    } catch (e) {
      if (channelReqRef.current !== reqId) return;
      setDiscoverError(String(e));
    } finally {
      if (channelReqRef.current === reqId) {
        setLoadingDiscover(false);
      }
    }
  }, []);

  const loadMoreDiscover = useCallback(async () => {
    if (loadingDiscover || loadingMoreDiscover || discoverDone) return;
    const reqId = channelReqRef.current;
    setLoadingMoreDiscover(true);
    try {
      if (channel === "jike") {
        if (!jikeRecNextKey) {
          setDiscoverDone(true);
          return;
        }
        const res = await api.jikeGetRecommendFeed(jikeRecNextKey);
        if (channelReqRef.current !== reqId) return;
        setJikeRecItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...res.items.filter((p) => !seen.has(p.id))];
        });
        setJikeRecNextKey(res.load_more_key || null);
        if (!res.load_more_key || res.items.length === 0) {
          setDiscoverDone(true);
        }
      } else {
        const next = discoverPage + 1;
        const list = await api.getDiscoverFeed(channel, next);
        if (channelReqRef.current !== reqId) return;
        if (list.length === 0) {
          setDiscoverDone(true);
        } else {
          setDiscoverItems((prev) => {
            const seen = new Set(prev.map((l) => l.id));
            const fresh = list.filter((l) => !seen.has(l.id));
            if (fresh.length === 0) {
              setDiscoverDone(true);
              return prev;
            }
            return [...prev, ...fresh];
          });
          setDiscoverPage(next);
        }
      }
    } catch (e) {
      onToast(`加载更多推荐失败：${e}`);
    } finally {
      setLoadingMoreDiscover(false);
    }
  }, [
    channel,
    discoverPage,
    jikeRecNextKey,
    loadingDiscover,
    loadingMoreDiscover,
    discoverDone,
    onToast,
  ]);

  useEffect(() => {
    loadHotSearch();
  }, [loadHotSearch]);

  useEffect(() => {
    loadDiscover(channel);
  }, [channel, loadDiscover]);

  // 响应全局 ⌘R 刷新
  useEffect(() => {
    if (reloadSeq === 0) return;
    if (lastKw) {
      doSearch(lastKw);
    } else {
      loadHotSearch();
      loadDiscover(channel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq]);

  useEffect(() => {
    if (lastKw) return;
    const el = discoverSentinelRef.current;
    if (!el) return;
    const ob = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadMoreDiscover();
        }
      },
      { rootMargin: "350px" }
    );
    ob.observe(el);
    return () => ob.disconnect();
  }, [lastKw, loadMoreDiscover]);

  async function doSearch(kw?: string) {
    const q = (kw ?? keyword).trim();
    if (!q) return;
    setKeyword(q);
    setLoading(true);
    setError(null);
    setLastKw(q);
    try {
      const list = await api.searchWeibo(q, 1);
      setItems(list);
      setPage(1);
      setDone(list.length === 0);
      if (list.length === 0) onToast("没有搜到相关微博喵～");
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  function clearSearch() {
    setKeyword("");
    setLastKw("");
    setItems([]);
    setError(null);
    setDone(false);
  }

  async function loadMore() {
    if (!lastKw || done || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = page + 1;
      const list = await api.searchWeibo(lastKw, next);
      if (list.length === 0) {
        setDone(true);
      } else {
        setItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...list.filter((l) => !seen.has(l.id))];
        });
        setPage(next);
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    if (seed && seedSeq) {
      doSearch(seed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedSeq]);

  const visibleHot = hotExpanded ? hotList.slice(0, 30) : hotList.slice(0, 10);
  const currentDiscoverCount =
    channel === "jike" ? jikeRecItems.length : discoverItems.length;
  const isBusy = loading || loadingDiscover || loadingHot;

  return (
    <div className="view-shell">
      <ViewToolbar
        title="发现搜索"
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onTitleClick={scrollToTop}
        center={
          <div className="mac-search-field">
            <IconSearch size={14} className="mac-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="搜索微博或话题 (⌘F)…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") doSearch();
                if (e.key === "Escape" && (keyword || lastKw)) clearSearch();
              }}
            />
            {(keyword || lastKw) && (
              <button
                type="button"
                className="mac-search-clear"
                onClick={clearSearch}
                title="清空搜索"
              >
                <IconClose size={11} />
              </button>
            )}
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
              className={`toolbar-icon-btn ${isBusy ? "spinning" : ""}`}
              onClick={() => {
                if (lastKw) doSearch(lastKw);
                else {
                  loadHotSearch();
                  loadDiscover(channel);
                }
              }}
              disabled={isBusy}
              title="刷新 (⌘R)"
            >
              <IconRefresh size={15} />
            </button>
          </>
        }
      />

      <div className="view-scroll" ref={scrollRef}>
        <div className="timeline search-view">
          {lastKw ? (
            <>
              <div className="search-result-bar">
                <button
                  type="button"
                  className="back-discover-btn"
                  onClick={clearSearch}
                >
                  <IconChevronLeft size={14} />
                  <span>返回发现</span>
                </button>
                <span className="search-result-meta">
                  「<b>{lastKw}</b>」{!loading && `· ${items.length} 条结果`}
                </span>
              </div>

              {error && <div className="error card">{error}</div>}
              {!loading && !error && items.length === 0 && (
                <div className="empty">「{lastKw}」没有搜到内容，换个关键词试试吧</div>
              )}

              {items.map((w) => (
                <WeiboCard
                  key={`${w.id}-${w.created_at}`}
                  w={w}
                  onToast={onToast}
                  onOpenUser={onOpenUser}
                  onOpenUserByName={onOpenUserByName}
                  onOpenTopic={onOpenTopic}
                  onUrl={onOpenUrl}
                  onOpenLightbox={onOpenLightbox}
                />
              ))}

              {items.length > 0 && (
                <div className="load-more-sentinel">
                  {loadingMore ? (
                    <span className="hint-center">正在加载更多…</span>
                  ) : done ? (
                    <span className="hint-center">没有更多搜索结果了</span>
                  ) : (
                    <button className="secondary" onClick={loadMore}>
                      加载更多
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {/* 实时热搜榜卡片 */}
              <section className="hot-search-card card">
                <div className="hot-search-head">
                  <div className="hot-search-title">
                    <IconFlame size={15} className="hot-flame-icon" />
                    <span>微博实时热搜</span>
                    {hotList.length > 0 && (
                      <span className="hot-search-count">Top {visibleHot.length}</span>
                    )}
                  </div>
                  <div className="hot-search-actions">
                    {hotList.length > 10 && (
                      <button
                        type="button"
                        className="hot-action-btn"
                        onClick={() => setHotExpanded((v) => !v)}
                      >
                        {hotExpanded
                          ? "收起"
                          : `展开更多 (${Math.min(hotList.length, 30)})`}
                      </button>
                    )}
                    <button
                      type="button"
                      className="hot-action-btn"
                      onClick={loadHotSearch}
                      disabled={loadingHot}
                      title="刷新热搜榜"
                    >
                      {loadingHot ? "刷新中…" : "刷新"}
                    </button>
                  </div>
                </div>

                {loadingHot && hotList.length === 0 ? (
                  <div className="hot-search-empty">正在加载实时热搜…</div>
                ) : hotList.length === 0 ? (
                  <div className="hot-search-empty">热搜榜暂不可用，稍后再试</div>
                ) : (
                  <div className="hot-search-grid">
                    {visibleHot.map((h, i) => (
                      <button
                        key={`${h.word}-${i}`}
                        type="button"
                        className="hot-search-item"
                        onClick={() => doSearch(h.word)}
                        title={h.word}
                      >
                        <span
                          className={`hot-rank ${
                            h.rank === 0 ? "top" : h.rank <= 3 ? "top3" : ""
                          }`}
                        >
                          {h.rank === 0 ? "顶" : h.rank || i + 1}
                        </span>
                        <span className="hot-word">{h.note || h.word}</span>
                        {h.label && (
                          <span className={`hot-tag tag-${h.label}`}>{h.label}</span>
                        )}
                        {h.num > 0 && (
                          <span className="hot-num">{formatHotNum(h.num)}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* 发现推荐频道栏 */}
              <div className="discover-bar">
                <div className="discover-channels">
                  {DISCOVER_CHANNELS.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      className={`discover-channel-btn ${
                        ch.id === "jike" ? "jike-channel" : ""
                      } ${channel === ch.id ? "active" : ""}`}
                      onClick={() => setChannel(ch.id)}
                    >
                      {ch.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="hot-action-btn"
                  onClick={() => loadDiscover(channel)}
                  disabled={loadingDiscover}
                  title="刷新推荐流"
                >
                  {loadingDiscover ? "加载中…" : "换一批"}
                </button>
              </div>

              {discoverError && (
                <div className="error card">
                  <span className="error-text">推荐流加载失败：{discoverError}</span>
                  <button
                    className="retry-btn"
                    onClick={() => loadDiscover(channel)}
                  >
                    重试
                  </button>
                </div>
              )}

              {loadingDiscover && currentDiscoverCount === 0 && (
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

              {!loadingDiscover && !discoverError && currentDiscoverCount === 0 && (
                <div className="empty">
                  {channel === "jike"
                    ? "暂时没有拿到即刻推荐动态，请确认即刻已登录或刷新试试"
                    : "这个频道暂时没有推荐内容，切换其他频道试试吧"}
                </div>
              )}

              {channel === "jike"
                ? jikeRecItems.map((p) => (
                    <JikePostCard
                      key={`discover-jike-${p.id}`}
                      p={p}
                      onToast={onToast}
                      onOpenUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                      onOpenTopic={(tid, tname) =>
                        setJikeTopicOverlay({ topicId: tid, topicName: tname })
                      }
                    />
                  ))
                : discoverItems.map((w) => (
                    <WeiboCard
                      key={`discover-${channel}-${w.id}`}
                      w={w}
                      onToast={onToast}
                      onOpenUser={onOpenUser}
                      onOpenUserByName={onOpenUserByName}
                      onOpenTopic={onOpenTopic}
                      onUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                    />
                  ))}

              <div ref={discoverSentinelRef} className="load-more-sentinel">
                {loadingMoreDiscover ? (
                  <span className="hint-center">
                    {channel === "jike"
                      ? "正在加载更多即刻推荐…"
                      : "正在加载更多推荐微博…"}
                  </span>
                ) : discoverDone && currentDiscoverCount > 0 ? (
                  <span className="hint-center">暂时没有更多推荐内容</span>
                ) : currentDiscoverCount > 0 ? (
                  <button className="secondary" onClick={loadMoreDiscover}>
                    加载更多推荐
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>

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
