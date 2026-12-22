// 即刻圈子（话题）视图：搜索圈子 + 圈内动态流（精选 / 广场，列表 / 照片流）
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, jikeOriginalPic, jikeThumb } from "../lib/api";
import { copyImageToClipboard, copyPlainText, showContextMenu } from "../lib/contextMenuBus";
import type { JikePostItem, JikeTopic } from "../lib/types";
import {
  IconChevronLeft,
  IconCopy,
  IconExternal,
  IconGrid,
  IconImage,
  IconList,
  IconPin,
  IconSearch,
  IconStar,
  IconTag,
} from "../components/Icons";
import type { LightboxItem, LightboxSetter } from "../components/Lightbox";
import GridImage from "../components/GridImage";
import JikePostCard from "../components/JikePostCard";

export interface JikeTopicsChangedDetail {
  topicId: string;
  subscribed?: boolean;
  inShortcuts?: boolean;
  topic?: JikeTopic;
}

/** 广播圈子收藏/置顶变更，供 JikeView 圈子栏与浮层实时同步 */
export function emitJikeTopicsChanged(detail: JikeTopicsChangedDetail) {
  window.dispatchEvent(new CustomEvent<JikeTopicsChangedDetail>("jike-topics-changed", { detail }));
}

/** 订阅数格式化：393221 → 39.3万 */
function subCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

/** 折叠空白并截断单行摘要 */
function shortExcerpt(text?: string | null, maxLen = 54): string {
  if (!text) return "";
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

interface TopicPhotoItem {
  url: string;
  postId: string;
  /** 所属原动态的网页链接（用于「查看原动态」） */
  postUrl: string;
  author: string;
  excerpt: string;
  picIndex: number;
  picTotal: number;
}

/** 圈子动态视图：支持弹窗浮层与内嵌进「圈子」Tab */
export function TopicFeedView({
  topicId,
  topicName,
  embedded = false,
  initialTopic,
  reloadSeq = 0,
  onToast,
  onClose,
  onOpenUrl,
  onOpenLightbox,
  onOpenTopic,
}: {
  topicId: string;
  topicName: string;
  embedded?: boolean;
  initialTopic?: JikeTopic;
  reloadSeq?: number;
  onToast: (msg: string) => void;
  onClose?: () => void;
  onOpenUrl?: (url: string) => void;
  onPreviewImage?: (url: string) => void;
  onOpenLightbox?: LightboxSetter;
  onOpenTopic?: (topicId: string, topicName: string) => void;
}) {
  const [tab, setTab] = useState<"selected" | "square">("selected");
  const [viewMode, setViewMode] = useState<"list" | "photos">("list");
  const [focusedPostId, setFocusedPostId] = useState<string | null>(null);
  const [topicInfo, setTopicInfo] = useState<JikeTopic | null>(
    initialTopic && initialTopic.id === topicId ? initialTopic : null
  );
  const [iconFailed, setIconFailed] = useState(false);
  const [subBusy, setSubBusy] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);

  const [items, setItems] = useState<JikePostItem[]>([]);
  const [nextKey, setNextKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const autoFillCountRef = useRef(0);
  const openSeqRef = useRef(0);
  const activeLightboxSessionRef = useRef<string | null>(null);

  // 同步外部传入的 initialTopic（切圈子时立即有图标和状态，不闪烁）
  useEffect(() => {
    setIconFailed(false);
    if (initialTopic && initialTopic.id === topicId) {
      setTopicInfo((prev) => (prev && prev.id === topicId ? { ...prev, ...initialTopic } : initialTopic));
    } else {
      setTopicInfo((prev) => (prev && prev.id === topicId ? prev : null));
    }
  }, [topicId, initialTopic]);

  // 拉取实时圈子详情（图标、订阅人数、subscribed、in_shortcuts）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const detail = await api.jikeGetTopicDetail(topicId);
        if (!alive) return;
        setTopicInfo(detail);
        setIconFailed(false);
      } catch {
        // 详情接口失败时保留已有基础信息，不阻塞内容浏览
      }
    })();
    return () => {
      alive = false;
    };
  }, [topicId, reloadSeq]);

  // 监听全局圈子变更事件，保持头部收藏/置顶按钮同步
  useEffect(() => {
    function onChanged(e: Event) {
      const detail = (e as CustomEvent<JikeTopicsChangedDetail>).detail;
      if (!detail || detail.topicId !== topicId) return;
      setTopicInfo((prev) => {
        const base: JikeTopic = prev ?? {
          id: topicId,
          content: topicName,
          brief_intro: "",
          subscribers_count: 0,
          thumbnail_url: "",
          subscribed: false,
          in_shortcuts: false,
        };
        const nextSub = detail.subscribed ?? base.subscribed ?? false;
        const nextPin =
          detail.inShortcuts !== undefined
            ? detail.inShortcuts
            : nextSub
            ? base.in_shortcuts ?? false
            : false;
        return {
          ...base,
          ...(detail.topic && detail.topic.id === topicId ? detail.topic : {}),
          subscribed: nextSub,
          in_shortcuts: nextPin,
        };
      });
    }
    window.addEventListener("jike-topics-changed", onChanged);
    return () => window.removeEventListener("jike-topics-changed", onChanged);
  }, [topicId, topicName]);

  // 切圈 / 换 Tab / 外部刷新时重置动态流
  useEffect(() => {
    setItems([]);
    setNextKey(null);
    setLoading(true);
    autoFillCountRef.current = 0;
    activeLightboxSessionRef.current = null;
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
  }, [topicId, tab, reloadSeq]);

  // 切到照片流时重置自动补页计数
  useEffect(() => {
    autoFillCountRef.current = 0;
  }, [viewMode]);

  // 加载更多动态（去重）
  const loadMore = useCallback(async () => {
    if (!nextKey || loadingMore || loading) return;
    setLoadingMore(true);
    try {
      const page = await api.jikeTopicFeed(topicId, tab, nextKey);
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...page.items.filter((x) => !seen.has(x.id))];
      });
      setNextKey(page.load_more_key || null);
    } catch (e) {
      onToast(`加载更多失败: ${e}`);
    } finally {
      setLoadingMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextKey, loadingMore, loading, topicId, tab]);

  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;

  /** 从照片流灯箱跳转到原动态：在本圈列表里则切回列表并滚动高亮，否则打开原动态网页 */
  const jumpToOriginalPost = useCallback(
    (ph: TopicPhotoItem) => {
      const inList = items.some((p) => p.id === ph.postId);
      if (inList) {
        setViewMode("list");
        setFocusedPostId(ph.postId);
        window.setTimeout(() => {
          const el = document.getElementById(`topic-post-${ph.postId}`);
          if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 60);
        return;
      }
      if (onOpenUrl) {
        onOpenUrl(ph.postUrl);
      } else {
        api.openExternal(ph.postUrl).catch((e) => onToast(`打开失败：${e}`));
      }
    },
    [items, onOpenUrl, onToast]
  );

  // 展平圈内所有动态的每一张图（含转发目标的配图），按原序去重
  const photos = useMemo<TopicPhotoItem[]>(() => {
    const out: TopicPhotoItem[] = [];
    const seen = new Set<string>();
    for (const p of items) {
      if (p.pictures.length > 0) {
        const excerpt = shortExcerpt(p.content);
        const picTotal = p.pictures.length;
        p.pictures.forEach((url, idx) => {
          if (!url || seen.has(url)) return;
          seen.add(url);
          out.push({
            url,
            postId: p.id,
            postUrl: p.post_url || `https://web.okjike.com/originalPost/${p.id}`,
            author: p.user_name,
            excerpt,
            picIndex: idx + 1,
            picTotal,
          });
        });
      }
      if (p.target && p.target.pictures.length > 0) {
        const excerpt = shortExcerpt(p.target.content || p.content);
        const picTotal = p.target.pictures.length;
        p.target.pictures.forEach((url, idx) => {
          if (!url || seen.has(url)) return;
          seen.add(url);
          const targetId = p.target!.id || p.id;
          out.push({
            url,
            postId: targetId,
            postUrl: `https://web.okjike.com/originalPost/${targetId}`,
            author: p.target!.user_name,
            excerpt,
            picIndex: idx + 1,
            picTotal,
          });
        });
      }
    }
    return out;
  }, [items]);

  // 照片流首屏图太少时自动补页（最多自动补 3 次）
  useEffect(() => {
    if (
      viewMode === "photos" &&
      !loading &&
      !loadingMore &&
      nextKey &&
      photos.length < 12 &&
      autoFillCountRef.current < 3
    ) {
      autoFillCountRef.current += 1;
      void loadMore();
    }
  }, [viewMode, loading, loadingMore, nextKey, photos.length, loadMore]);

  // 照片流灯箱画廊数据：网格用 480 缩略图秒显，点开自动加载未压缩原图（失败退回 1500 中图）
  const photoLightboxItems = useMemo<LightboxItem[]>(
    () =>
      photos.map((ph) => {
        const thumb = jikeThumb(ph.url, 480);
        const original = jikeOriginalPic(ph.url);
        return {
          src: original,
          thumb: thumb !== ph.url ? thumb : undefined,
          rawUrl: original,
          fallback: original !== ph.url ? ph.url : undefined,
          caption: `${ph.author}${ph.excerpt ? ` · ${ph.excerpt}` : ""}`,
          action: {
            label: "查看原动态",
            onClick: () => {
              void jumpToOriginalPost(ph);
            },
          },
        };
      }),
    [photos, jumpToOriginalPost]
  );

  // 照片流续页拉来新图时，无缝追加进当前正打开的灯箱（不重置索引与缩放）
  useEffect(() => {
    const activeSid = activeLightboxSessionRef.current;
    if (!activeSid || !onOpenLightbox || photoLightboxItems.length === 0) return;
    onOpenLightbox((prev) => {
      if (!prev || prev.sessionId !== activeSid) return prev;
      if (prev.items.length === photoLightboxItems.length) return prev;
      return { ...prev, items: photoLightboxItems };
    });
  }, [photoLightboxItems, onOpenLightbox]);

  const openPhotoAt = useCallback(
    (idx: number) => {
      if (!onOpenLightbox || photoLightboxItems.length === 0) return;
      const seq = ++openSeqRef.current;
      const sessionId = `topic-photos:${topicId}:${tab}:${seq}`;
      activeLightboxSessionRef.current = sessionId;
      onOpenLightbox({
        items: photoLightboxItems,
        index: Math.max(0, Math.min(idx, photoLightboxItems.length - 1)),
        loop: false,
        sessionId,
        onReachEnd: () => {
          void loadMoreRef.current();
        },
      });
    },
    [onOpenLightbox, photoLightboxItems, topicId, tab]
  );

  const handlePhotoContextMenu = useCallback(
    (e: React.MouseEvent, ph: TopicPhotoItem, idx: number) => {
      showContextMenu(e, [
        {
          label: "查看大图",
          icon: <IconImage size={13} />,
          disabled: !onOpenLightbox,
          onSelect: () => openPhotoAt(idx),
        },
        {
          label: "查看原动态",
          icon: <IconExternal size={13} />,
          onSelect: () => jumpToOriginalPost(ph),
        },
        {
          label: "复制图片",
          icon: <IconImage size={13} />,
          onSelect: () => {
            void copyImageToClipboard(ph.url, onToast);
          },
        },
        { type: "separator" },
        {
          label: "复制图片链接",
          icon: <IconCopy size={13} />,
          onSelect: async () => {
            const ok = await copyPlainText(ph.url);
            onToast(ok ? "已复制图片链接 📋" : "复制失败");
          },
        },
        {
          label: "在浏览器中打开原图",
          icon: <IconExternal size={13} />,
          onSelect: () => {
            api.openExternal(ph.url).catch((err) => onToast(`打开失败：${err}`));
          },
        },
      ]);
    },
    [onOpenLightbox, openPhotoAt, jumpToOriginalPost, onToast]
  );

  // 滚动到底自动翻页
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const ob = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) void loadMore();
      },
      { rootMargin: "400px" }
    );
    ob.observe(el);
    return () => ob.disconnect();
  }, [loadMore]);

  // 仅浮层模式下按 Esc 关闭（冒泡阶段，确保灯箱打开时先关灯箱）
  useEffect(() => {
    if (embedded || !onClose) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose?.();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [embedded, onClose]);

  const subscribed = Boolean(topicInfo?.subscribed);
  const inShortcuts = Boolean(topicInfo?.in_shortcuts);
  const displayName = topicInfo?.content || topicName;
  const displayThumb = !iconFailed && topicInfo?.thumbnail_url ? topicInfo.thumbnail_url : "";

  async function toggleSubscribe() {
    if (subBusy) return;
    const prevSub = subscribed;
    const prevPin = inShortcuts;
    const nextSub = !prevSub;
    const nextPin = nextSub ? prevPin : false;
    setSubBusy(true);
    setTopicInfo((prev) => ({
      ...(prev ?? {
        id: topicId,
        content: displayName,
        brief_intro: "",
        subscribers_count: 0,
        thumbnail_url: "",
      }),
      subscribed: nextSub,
      in_shortcuts: nextPin,
    }));
    try {
      await api.jikeSetTopicSubscription(topicId, nextSub);
      onToast(nextSub ? `已收藏圈子「${displayName}」` : `已取消收藏「${displayName}」`);
      const nextTopic: JikeTopic = {
        ...(topicInfo ?? {
          id: topicId,
          content: displayName,
          brief_intro: "",
          subscribers_count: 0,
          thumbnail_url: "",
        }),
        subscribed: nextSub,
        in_shortcuts: nextPin,
      };
      emitJikeTopicsChanged({
        topicId,
        subscribed: nextSub,
        inShortcuts: nextPin,
        topic: nextTopic,
      });
    } catch (e) {
      setTopicInfo((prev) =>
        prev ? { ...prev, subscribed: prevSub, in_shortcuts: prevPin } : prev
      );
      onToast(`操作失败: ${e}`);
    } finally {
      setSubBusy(false);
    }
  }

  async function toggleShortcut() {
    if (pinBusy || !subscribed) return;
    const prevPin = inShortcuts;
    const nextPin = !prevPin;
    setPinBusy(true);
    setTopicInfo((prev) => (prev ? { ...prev, in_shortcuts: nextPin } : prev));
    try {
      await api.jikeSetTopicShortcut(topicId, nextPin);
      onToast(nextPin ? `已置顶「${displayName}」到常用圈子` : `已取消置顶「${displayName}」`);
      emitJikeTopicsChanged({
        topicId,
        subscribed: true,
        inShortcuts: nextPin,
        topic: topicInfo ? { ...topicInfo, in_shortcuts: nextPin } : undefined,
      });
    } catch (e) {
      setTopicInfo((prev) => (prev ? { ...prev, in_shortcuts: prevPin } : prev));
      const msg = String(e);
      onToast(
        msg.includes("6") || msg.toLowerCase().includes("limit")
          ? `置顶失败：常用圈子最多置顶 6 个（${msg}）`
          : `置顶操作失败: ${msg}`
      );
    } finally {
      setPinBusy(false);
    }
  }

  const headerNode = (
    <div
      className={`topic-feed-head ${embedded ? "is-embedded" : ""}`}
      data-tauri-drag-region={!embedded ? true : undefined}
    >
      {!embedded && onClose && (
        <button type="button" className="back-btn" onClick={onClose} title="返回 (Esc)">
          <IconChevronLeft size={15} />
        </button>
      )}
      <div className="topic-feed-title">
        {displayThumb ? (
          <img
            src={displayThumb}
            alt=""
            className="topic-feed-icon"
            referrerPolicy="no-referrer"
            onError={() => setIconFailed(true)}
          />
        ) : (
          <span className="topic-feed-emoji">
            <IconTag size={14} />
          </span>
        )}
        <div className="topic-feed-title-text">
          <span className="topic-feed-name" title={displayName}>
            {displayName}
          </span>
          {topicInfo && topicInfo.subscribers_count > 0 && (
            <span className="topic-feed-subs">{subCount(topicInfo.subscribers_count)} 订阅</span>
          )}
        </div>
      </div>

      <div className="topic-feed-controls">
        <button
          type="button"
          className={`topic-sub-btn ${subscribed ? "active" : ""}`}
          onClick={toggleSubscribe}
          disabled={subBusy}
          title={subscribed ? "点击取消线上收藏/退出圈子" : "加入并同步收藏到即刻线上"}
        >
          <IconStar size={12} filled={subscribed} />
          <span>{subscribed ? "已收藏" : "收藏"}</span>
        </button>

        {subscribed && (
          <button
            type="button"
            className={`topic-pin-btn ${inShortcuts ? "active" : ""}`}
            onClick={toggleShortcut}
            disabled={pinBusy}
            title={inShortcuts ? "取消置顶常用圈子" : "置顶到常用圈子"}
          >
            <IconPin size={12} filled={inShortcuts} />
          </button>
        )}

        <div className="mac-segmented mac-segmented-sm topic-feed-tabs" role="tablist" aria-label="圈子分区">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "selected"}
            className={tab === "selected" ? "active" : ""}
            onClick={() => setTab("selected")}
          >
            精选
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "square"}
            className={tab === "square" ? "active" : ""}
            onClick={() => setTab("square")}
          >
            广场
          </button>
        </div>

        <div className="mac-segmented mac-segmented-sm topic-mode-tabs" role="tablist" aria-label="展示模式">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "list"}
            className={viewMode === "list" ? "active" : ""}
            onClick={() => setViewMode("list")}
            title="列表模式"
          >
            <IconList size={12} />
            <span>列表</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "photos"}
            className={viewMode === "photos" ? "active" : ""}
            onClick={() => setViewMode("photos")}
            title="照片流模式（每张配图展开进网格）"
          >
            <IconGrid size={12} />
            <span>照片流</span>
          </button>
        </div>
      </div>
    </div>
  );

  const bodyNode = (
    <div className={`topic-feed-body ${embedded ? "is-embedded" : ""}`}>
      {loading && (
        <div className="skeleton-list">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-card shimmer" />
          ))}
        </div>
      )}

      {!loading && viewMode === "list" && items.length === 0 && (
        <div className="hint-center">这个圈子暂时还没有动态哦～</div>
      )}

      {!loading && viewMode === "list" && (
        <div className="topic-list-stack">
          {items.map((p) => (
            <div
              key={p.id}
              id={`topic-post-${p.id}`}
              className={focusedPostId === p.id ? "jike-focused-target" : ""}
            >
              <JikePostCard
                p={p}
                onToast={onToast}
                onOpenUrl={onOpenUrl}
                onOpenLightbox={onOpenLightbox}
                onOpenTopic={onOpenTopic}
                initialExpandComments={focusedPostId === p.id}
              />
            </div>
          ))}
        </div>
      )}

      {!loading && viewMode === "photos" && photos.length === 0 && !loadingMore && !nextKey && (
        <div className="hint-center topic-photos-empty">
          <p>这个圈子里还没有带图动态，切回列表看看吧～</p>
          <button type="button" className="secondary" onClick={() => setViewMode("list")}>
            切回列表模式
          </button>
        </div>
      )}

      {!loading && viewMode === "photos" && photos.length > 0 && (
        <div className="topic-photo-grid">
          {photos.map((ph, idx) => (
            <div
              key={`${ph.postId}-${ph.picIndex}-${idx}`}
              className="topic-photo-tile clickable"
              onClick={() => openPhotoAt(idx)}
              onContextMenu={(e) => handlePhotoContextMenu(e, ph, idx)}
              title={`${ph.author}${ph.excerpt ? `：${ph.excerpt}` : ""}`}
            >
              <GridImage src={jikeThumb(ph.url, 480)} fallbackSrc={ph.url} className="topic-photo-img" />
              {ph.picTotal > 1 && (
                <span className="topic-photo-badge">
                  {ph.picIndex}/{ph.picTotal}
                </span>
              )}
              <div className="topic-photo-caption">
                <span className="topic-photo-author">{ph.author}</span>
                {ph.excerpt && <span className="topic-photo-excerpt">{ph.excerpt}</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {!loading && nextKey && (
        <div className="jike-comments-more">
          <button
            type="button"
            className="jike-load-more-btn"
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {loadingMore
              ? viewMode === "photos"
                ? "正在加载更多图片…"
                : "加载中…"
              : viewMode === "photos"
              ? "加载更多图片 ↓"
              : "加载更多动态 ↓"}
          </button>
        </div>
      )}
      <div ref={sentinelRef} />
    </div>
  );

  if (embedded) {
    return (
      <div className="topic-feed-embedded">
        {headerNode}
        {bodyNode}
      </div>
    );
  }

  return (
    <div className="profile-view mac-sheet-overlay" onClick={onClose}>
      <div className="profile-panel topic-feed-panel" onClick={(e) => e.stopPropagation()}>
        {headerNode}
        {bodyNode}
      </div>
    </div>
  );
}

/** 圈子搜索浮层 */
export function TopicSearchView({
  subscribedTopics = [],
  onToast,
  onClose,
  onOpenTopic,
  onOpenUrl,
}: {
  subscribedTopics?: JikeTopic[];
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
  const [subOverrides, setSubOverrides] = useState<Record<string, boolean>>({});
  const [busySubIds, setBusySubIds] = useState<Record<string, boolean>>({});

  const subscribedIdSet = useMemo(
    () => new Set(subscribedTopics.map((t) => t.id)),
    [subscribedTopics]
  );

  // 同步外部收藏变更
  useEffect(() => {
    function onChanged(e: Event) {
      const detail = (e as CustomEvent<JikeTopicsChangedDetail>).detail;
      if (!detail || detail.subscribed === undefined) return;
      setSubOverrides((prev) => ({ ...prev, [detail.topicId]: detail.subscribed! }));
    }
    window.addEventListener("jike-topics-changed", onChanged);
    return () => window.removeEventListener("jike-topics-changed", onChanged);
  }, []);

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
      setTopics((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...page.topics.filter((x) => !seen.has(x.id))];
      });
      setNextKey(page.load_more_key || null);
    } catch (e) {
      onToast(`加载更多圈子失败: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function toggleResultSub(e: React.MouseEvent, t: JikeTopic) {
    e.stopPropagation();
    if (busySubIds[t.id]) return;
    const prevSub =
      subOverrides[t.id] !== undefined
        ? subOverrides[t.id]
        : Boolean(t.subscribed || subscribedIdSet.has(t.id));
    const nextSub = !prevSub;
    setBusySubIds((prev) => ({ ...prev, [t.id]: true }));
    setSubOverrides((prev) => ({ ...prev, [t.id]: nextSub }));
    try {
      await api.jikeSetTopicSubscription(t.id, nextSub);
      onToast(nextSub ? `已收藏圈子「${t.content}」` : `已取消收藏「${t.content}」`);
      emitJikeTopicsChanged({
        topicId: t.id,
        subscribed: nextSub,
        inShortcuts: nextSub ? t.in_shortcuts : false,
        topic: { ...t, subscribed: nextSub, in_shortcuts: nextSub ? t.in_shortcuts : false },
      });
    } catch (err) {
      setSubOverrides((prev) => ({ ...prev, [t.id]: prevSub }));
      onToast(`操作失败: ${err}`);
    } finally {
      setBusySubIds((prev) => ({ ...prev, [t.id]: false }));
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const quickTopics = subscribedTopics.slice(0, 8);

  return (
    <div className="profile-view mac-sheet-overlay" onClick={onClose}>
      <div className="profile-panel topic-feed-panel" onClick={(e) => e.stopPropagation()}>
        <div className="topic-feed-head" data-tauri-drag-region>
          <button type="button" className="back-btn" onClick={onClose} title="返回 (Esc)">
            <IconChevronLeft size={15} />
          </button>
          <div className="topic-feed-title">
            <span className="topic-feed-emoji">
              <IconSearch size={14} />
            </span>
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
                void doSearch();
              }
            }}
            autoFocus
          />
          <button type="button" className="primary" onClick={() => void doSearch()} disabled={loading}>
            {loading ? "…" : "搜索"}
          </button>
        </div>

        <div className="topic-feed-body">
          {!searched && !loading && (
            <>
              {quickTopics.length > 0 && (
                <div className="topic-quick-subs">
                  <div className="topic-quick-subs-title">我的收藏圈子</div>
                  <div className="topic-quick-subs-grid">
                    {quickTopics.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className="topic-quick-chip"
                        onClick={() => onOpenTopic(t.id, t.content)}
                        title={t.content}
                      >
                        {t.thumbnail_url ? (
                          <img
                            src={t.thumbnail_url}
                            alt=""
                            className="topic-quick-icon"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = "none";
                            }}
                          />
                        ) : (
                          <IconTag size={12} />
                        )}
                        <span className="topic-quick-label">{t.content}</span>
                        {t.in_shortcuts && <IconStar size={10} filled className="topic-pill-star" />}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="hint-center">
                搜一个关键词看看有哪些有趣的圈子吧 ⚡️
                <div className="topic-search-examples">
                  {["程序员", "AI", "开源", "独立开发"].map((w) => (
                    <button
                      key={w}
                      type="button"
                      className="topic-example-chip"
                      onClick={() => void doSearch(w)}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {searched && !loading && topics.length === 0 && (
            <div className="hint-center">没有找到相关圈子，换个关键词试试喵～</div>
          )}

          {topics.map((t) => {
            const isSub =
              subOverrides[t.id] !== undefined
                ? subOverrides[t.id]
                : Boolean(t.subscribed || subscribedIdSet.has(t.id));
            return (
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
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                  />
                ) : (
                  <div className="topic-result-thumb topic-thumb-fallback">
                    <IconTag size={20} />
                  </div>
                )}
                <div className="topic-result-info">
                  <div className="topic-result-name">{t.content}</div>
                  {t.brief_intro && <div className="topic-result-desc">{t.brief_intro}</div>}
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
                <button
                  type="button"
                  className={`topic-result-star-btn ${isSub ? "active" : ""}`}
                  onClick={(e) => void toggleResultSub(e, t)}
                  disabled={Boolean(busySubIds[t.id])}
                  title={isSub ? "已收藏（点击取消收藏）" : "收藏此圈子（同步即刻线上）"}
                >
                  <IconStar size={15} filled={isSub} />
                </button>
              </div>
            );
          })}

          {nextKey && (
            <div className="jike-comments-more">
              <button
                type="button"
                className="jike-load-more-btn"
                onClick={() => void loadMore()}
                disabled={loading}
              >
                {loading ? "加载中…" : "加载更多圈子 ↓"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
