import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  IconChevronDown,
  IconCompose,
  IconExternal,
  IconPin,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconStar,
  IconTag,
} from "../components/Icons";
import JikePostCard from "../components/JikePostCard";
import type { LightboxSetter } from "../components/Lightbox";
import ViewToolbar from "../components/ViewToolbar";
import {
  TopicFeedView,
  TopicSearchView,
  emitJikeTopicsChanged,
  type JikeTopicsChangedDetail,
} from "./TopicFeedView";
import { api, prettyTime } from "../lib/api";
import { showContextMenu } from "../lib/contextMenuBus";
import type { JikeAccount, JikeNotificationItem, JikePostItem, JikeTopic } from "../lib/types";

const DEFAULT_AVATAR =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='50' fill='%233a3a3c'/%3E%3Ccircle cx='50' cy='38' r='18' fill='%238e8e93'/%3E%3Cpath d='M22 82 C22 64 36 58 50 58 C64 58 78 64 78 82 Z' fill='%238e8e93'/%3E%3C/svg%3E";

type JikeSubTab = "feed" | "recommend" | "topics" | "notifications";

/** 合并线上置顶常用与订阅列表：置顶排最前并标 in_shortcuts=true，其余按订阅顺序去重 */
function mergeOnlineTopics(shortcuts: JikeTopic[], subscribed: JikeTopic[]): JikeTopic[] {
  const seen = new Set<string>();
  const out: JikeTopic[] = [];
  const subById = new Map(subscribed.map((t) => [t.id, t]));
  for (const s of shortcuts) {
    if (!s.id || seen.has(s.id)) continue;
    seen.add(s.id);
    const subMatch = subById.get(s.id);
    out.push({
      ...subMatch,
      ...s,
      thumbnail_url: s.thumbnail_url || subMatch?.thumbnail_url || "",
      subscribers_count: s.subscribers_count || subMatch?.subscribers_count || 0,
      subscribed: true,
      in_shortcuts: true,
    });
  }
  for (const t of subscribed) {
    if (!t.id || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({
      ...t,
      subscribed: true,
      in_shortcuts: false,
    });
  }
  return out;
}

interface Props {
  onToast: (msg: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenLightbox?: LightboxSetter;
  reloadSeq?: number;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenCompose?: () => void;
}

export default function JikeView({
  onToast,
  onOpenUrl,
  onOpenLightbox,
  reloadSeq = 0,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenCompose,
}: Props) {
  const [account, setAccount] = useState<JikeAccount | null>(null);
  const [loadingAccount, setLoadingAccount] = useState(true);
  const [jikeLoggingIn, setJikeLoggingIn] = useState(false);
  const jikeLoginPending = useRef(false);

  const [subTab, setSubTab] = useState<JikeSubTab>("feed");

  // 关注 Feed
  const [posts, setPosts] = useState<JikePostItem[]>([]);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextKey, setNextKey] = useState<string | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);

  // 推荐信息流
  const [recPosts, setRecPosts] = useState<JikePostItem[]>([]);
  const [loadingRec, setLoadingRec] = useState(false);
  const [loadingMoreRec, setLoadingMoreRec] = useState(false);
  const [recNextKey, setRecNextKey] = useState<string | null>(null);
  const [recError, setRecError] = useState<string | null>(null);

  // 线上圈子（置顶常用 + 已订阅）
  const [subscribedTopics, setSubscribedTopics] = useState<JikeTopic[]>([]);
  const [shortcutIds, setShortcutIds] = useState<Set<string>>(() => new Set());
  const [topicsNextKey, setTopicsNextKey] = useState<string | null>(null);
  const [loadingTopics, setLoadingTopics] = useState(false);
  const [loadingMoreTopics, setLoadingMoreTopics] = useState(false);
  const [topicsLoaded, setTopicsLoaded] = useState(false);
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [topicFeedReloadSeq, setTopicFeedReloadSeq] = useState(0);
  const [topicsExpanded, setTopicsExpanded] = useState(false);
  const [topicsOverflow, setTopicsOverflow] = useState(false);
  const [topicFilter, setTopicFilter] = useState("");
  const topicsStripRef = useRef<HTMLDivElement>(null);

  // 通知
  const [notifs, setNotifs] = useState<JikeNotificationItem[]>([]);
  const [loadingNotifs, setLoadingNotifs] = useState(false);
  const [focusedPostId, setFocusedPostId] = useState<string | null>(null);

  // 圈子浮层
  const [topicOverlay, setTopicOverlay] = useState<
    | { mode: "search" }
    | { mode: "feed"; topicId: string; topicName: string }
    | null
  >(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const recSentinelRef = useRef<HTMLDivElement>(null);

  const scrollToTop = useCallback(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const visibleTopics = useMemo(() => {
    const q = topicsExpanded ? topicFilter.trim().toLowerCase() : "";
    if (!q) return subscribedTopics;
    return subscribedTopics.filter((t) => t.content.toLowerCase().includes(q));
  }, [subscribedTopics, topicsExpanded, topicFilter]);

  // 检测折叠态（最多 2 行）下圈子药丸是否溢出，决定是否显示「全部」展开按钮
  useEffect(() => {
    if (subTab !== "topics" || topicsExpanded) return;
    const el = topicsStripRef.current;
    if (!el) return;
    const measure = () => {
      setTopicsOverflow(el.scrollHeight > el.clientHeight + 2);
    };
    measure();
    const raf = requestAnimationFrame(measure);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [subTab, topicsExpanded, subscribedTopics]);

  const loadTopics = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingTopics(true);
      try {
        const [shortcutsRes, subscribedRes] = await Promise.allSettled([
          api.jikeListShortcutTopics(),
          api.jikeListSubscribedTopics(null),
        ]);
        const shortcuts = shortcutsRes.status === "fulfilled" ? shortcutsRes.value : [];
        const subPage =
          subscribedRes.status === "fulfilled"
            ? subscribedRes.value
            : { topics: [], load_more_key: null };

        if (shortcutsRes.status === "rejected" && subscribedRes.status === "rejected") {
          if (!silent) onToast(`加载圈子列表失败: ${subscribedRes.reason}`);
          return;
        }

        const merged = mergeOnlineTopics(shortcuts, subPage.topics);
        setSubscribedTopics(merged);
        setShortcutIds(new Set(shortcuts.map((s) => s.id)));
        setTopicsNextKey(subPage.load_more_key || null);
        setTopicsLoaded(true);
        setSelectedTopicId((cur) => {
          if (cur && merged.some((t) => t.id === cur)) return cur;
          return merged[0]?.id ?? null;
        });
      } catch (e) {
        if (!silent) onToast(`加载圈子列表失败: ${e}`);
      } finally {
        if (!silent) setLoadingTopics(false);
      }
    },
    [onToast]
  );

  const loadMoreTopics = useCallback(async () => {
    if (!topicsNextKey || loadingMoreTopics || loadingTopics) return;
    setLoadingMoreTopics(true);
    try {
      const page = await api.jikeListSubscribedTopics(topicsNextKey);
      setSubscribedTopics((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        const additions = page.topics
          .filter((t) => t.id && !seen.has(t.id))
          .map((t) => ({
            ...t,
            subscribed: true,
            in_shortcuts: shortcutIds.has(t.id) || Boolean(t.in_shortcuts),
          }));
        return [...prev, ...additions];
      });
      setTopicsNextKey(page.load_more_key || null);
    } catch (e) {
      onToast(`加载更多圈子失败: ${e}`);
    } finally {
      setLoadingMoreTopics(false);
    }
  }, [topicsNextKey, loadingMoreTopics, loadingTopics, shortcutIds, onToast]);

  useEffect(() => {
    loadAccount();
    // 设置页也能发起登录/退出：这里只负责刷新，提示只给发起方弹一次
    const un = listen<{ ok: boolean; screen_name?: string; error?: string }>(
      "jike-login-done",
      (e) => {
        const mine = jikeLoginPending.current;
        jikeLoginPending.current = false;
        setJikeLoggingIn(false);
        if (mine) {
          onToast(
            e.payload.ok
              ? `即刻登录成功：${e.payload.screen_name || ""}`
              : `即刻登录失败：${e.payload.error}`
          );
        }
        if (e.payload.ok) loadAccount();
      }
    );
    const unChanged = listen("jike-account-changed", () => {
      setPosts([]);
      setSubscribedTopics([]);
      setShortcutIds(new Set());
      setTopicsNextKey(null);
      setTopicsLoaded(false);
      setSelectedTopicId(null);
      loadAccount();
    });
    // 其他视图（如即刻详情浮层）请求打开某个圈子浮层
    function onOpenTopic(e: Event) {
      const detail = (e as CustomEvent<{ topicId: string; topicName: string }>).detail;
      if (!detail?.topicId) return;
      setTopicOverlay({ mode: "feed", topicId: detail.topicId, topicName: detail.topicName });
    }
    window.addEventListener("jike-open-topic", onOpenTopic);
    return () => {
      un.then((f) => f());
      unChanged.then((f) => f());
      window.removeEventListener("jike-open-topic", onOpenTopic);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 监听全局圈子收藏/置顶变更，实时更新圈子栏并静默对齐线上顺序
  useEffect(() => {
    function onTopicsChanged(e: Event) {
      const detail = (e as CustomEvent<JikeTopicsChangedDetail>).detail;
      if (!detail || !detail.topicId) return;

      setSubscribedTopics((prev) => {
        let next = [...prev];
        if (detail.subscribed === false) {
          next = next.filter((t) => t.id !== detail.topicId);
        } else if (detail.subscribed === true) {
          const idx = next.findIndex((t) => t.id === detail.topicId);
          if (idx >= 0) {
            next[idx] = {
              ...next[idx],
              ...(detail.topic ?? {}),
              subscribed: true,
              in_shortcuts:
                detail.inShortcuts !== undefined ? detail.inShortcuts : next[idx].in_shortcuts,
            };
          } else if (detail.topic) {
            next.push({
              ...detail.topic,
              subscribed: true,
              in_shortcuts: Boolean(detail.inShortcuts ?? detail.topic.in_shortcuts),
            });
          }
        } else if (detail.inShortcuts !== undefined) {
          next = next.map((t) =>
            t.id === detail.topicId ? { ...t, in_shortcuts: detail.inShortcuts } : t
          );
        }

        // 置顶圈子排最前
        const pinned = next.filter((t) => t.in_shortcuts);
        const others = next.filter((t) => !t.in_shortcuts);
        const sorted = [...pinned, ...others];

        setSelectedTopicId((cur) => {
          if (detail.subscribed === false && cur === detail.topicId) {
            return sorted[0]?.id ?? null;
          }
          if (!cur && sorted.length > 0) return sorted[0].id;
          return cur;
        });

        setShortcutIds(new Set(pinned.map((t) => t.id)));
        return sorted;
      });

      if (account) {
        void loadTopics(true);
      }
    }
    window.addEventListener("jike-topics-changed", onTopicsChanged);
    return () => window.removeEventListener("jike-topics-changed", onTopicsChanged);
  }, [account, loadTopics]);

  async function handleJikeLogin() {
    setJikeLoggingIn(true);
    jikeLoginPending.current = true;
    try {
      await api.openJikeLoginWindow();
      onToast("已打开即刻登录窗口，请用即刻 App 扫码～");
    } catch (e) {
      jikeLoginPending.current = false;
      setJikeLoggingIn(false);
      onToast(String(e));
    }
  }

  // 响应全局 ⌘R / 发即刻后的刷新
  useEffect(() => {
    if (reloadSeq === 0 || !account) return;
    if (subTab === "feed") loadFeed();
    else if (subTab === "recommend") loadRecommend();
    else if (subTab === "topics") {
      void loadTopics();
      setTopicFeedReloadSeq((n) => n + 1);
    } else loadNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq]);

  async function loadAccount() {
    setLoadingAccount(true);
    try {
      const acc = await api.jikeGetAccount();
      setAccount(acc);
      if (acc) {
        loadFeed();
        void loadTopics();
      }
    } catch (e) {
      setFeedError(String(e));
    } finally {
      setLoadingAccount(false);
    }
  }

  async function loadFeed() {
    setLoadingFeed(true);
    setFeedError(null);
    try {
      const res = await api.jikeGetFollowingFeed(null);
      setPosts(res.items);
      setNextKey(res.load_more_key || null);
    } catch (e) {
      setFeedError(String(e));
    } finally {
      setLoadingFeed(false);
    }
  }

  async function loadMoreFeed() {
    if (!nextKey || loadingMore || loadingFeed) return;
    setLoadingMore(true);
    try {
      const res = await api.jikeGetFollowingFeed(nextKey);
      setPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...res.items.filter((p) => !seen.has(p.id))];
      });
      setNextKey(res.load_more_key || null);
    } catch (e) {
      onToast(`加载更多动态失败: ${e}`);
    } finally {
      setLoadingMore(false);
    }
  }

  async function loadRecommend() {
    setLoadingRec(true);
    setRecError(null);
    try {
      const res = await api.jikeGetRecommendFeed(null);
      setRecPosts(res.items);
      setRecNextKey(res.load_more_key || null);
    } catch (e) {
      setRecError(String(e));
    } finally {
      setLoadingRec(false);
    }
  }

  async function loadMoreRecommend() {
    if (!recNextKey || loadingMoreRec || loadingRec) return;
    setLoadingMoreRec(true);
    try {
      const res = await api.jikeGetRecommendFeed(recNextKey);
      setRecPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...res.items.filter((p) => !seen.has(p.id))];
      });
      setRecNextKey(res.load_more_key || null);
    } catch (e) {
      onToast(`加载更多推荐失败: ${e}`);
    } finally {
      setLoadingMoreRec(false);
    }
  }

  async function loadNotifications() {
    setLoadingNotifs(true);
    try {
      const list = await api.jikeGetNotifications();
      setNotifs(list);
    } catch (e) {
      onToast(`加载通知失败: ${e}`);
    } finally {
      setLoadingNotifs(false);
    }
  }

  function handleNotificationClick(n: JikeNotificationItem) {
    if (n.target_id) {
      const targetId = n.target_id;
      const found = posts.some((p) => p.id === targetId);
      setSubTab("feed");
      setFocusedPostId(targetId);
      if (found) {
        onToast("已定位至目标动态");
      } else {
        onToast("目标动态不在当前首页流中，已切回关注动态");
      }
    }
  }

  useEffect(() => {
    if (subTab !== "feed" || !nextKey || loadingMore || loadingFeed) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMoreFeed();
      },
      { rootMargin: "300px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, nextKey, loadingMore, loadingFeed]);

  useEffect(() => {
    if (subTab !== "recommend" || !recNextKey || loadingMoreRec || loadingRec) return;
    const el = recSentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMoreRecommend();
      },
      { rootMargin: "300px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, recNextKey, loadingMoreRec, loadingRec]);

  function switchTab(t: JikeSubTab) {
    setSubTab(t);
    if (t === "recommend" && recPosts.length === 0) {
      loadRecommend();
    } else if (t === "topics" && !topicsLoaded && !loadingTopics) {
      void loadTopics();
    } else if (t === "notifications" && notifs.length === 0) {
      loadNotifications();
    }
  }

  const handleTopicPillContextMenu = useCallback(
    (e: React.MouseEvent, t: JikeTopic) => {
      const pinned = Boolean(t.in_shortcuts || shortcutIds.has(t.id));
      showContextMenu(e, [
        {
          label: pinned ? "取消置顶" : "置顶到常用",
          icon: <IconPin size={13} filled={pinned} />,
          onSelect: async () => {
            try {
              await api.jikeSetTopicShortcut(t.id, !pinned);
              onToast(!pinned ? `已置顶「${t.content}」到常用圈子` : `已取消置顶「${t.content}」`);
              emitJikeTopicsChanged({
                topicId: t.id,
                subscribed: true,
                inShortcuts: !pinned,
                topic: { ...t, in_shortcuts: !pinned },
              });
            } catch (err) {
              const msg = String(err);
              onToast(
                msg.includes("6") || msg.toLowerCase().includes("limit")
                  ? `置顶失败：常用圈子最多置顶 6 个（${msg}）`
                  : `置顶操作失败: ${msg}`
              );
            }
          },
        },
        {
          label: "取消收藏（退出圈子）",
          icon: <IconStar size={13} />,
          onSelect: async () => {
            try {
              await api.jikeSetTopicSubscription(t.id, false);
              onToast(`已取消收藏「${t.content}」`);
              emitJikeTopicsChanged({
                topicId: t.id,
                subscribed: false,
                inShortcuts: false,
              });
            } catch (err) {
              onToast(`取消收藏失败: ${err}`);
            }
          },
        },
        { type: "separator" },
        {
          label: "在浏览器中打开圈子",
          icon: <IconExternal size={13} />,
          onSelect: () => {
            onOpenUrl?.(`https://web.okjike.com/topic/${t.id}`);
          },
        },
      ]);
    },
    [shortcutIds, onToast, onOpenUrl]
  );

  const selectedTopic = useMemo(
    () =>
      subscribedTopics.find((t) => t.id === selectedTopicId) ??
      subscribedTopics[0] ??
      null,
    [subscribedTopics, selectedTopicId]
  );

  const isBusy =
    (subTab === "feed" && loadingFeed) ||
    (subTab === "recommend" && loadingRec) ||
    (subTab === "topics" && loadingTopics) ||
    (subTab === "notifications" && loadingNotifs);

  function refreshActive() {
    if (!account) {
      loadAccount();
      return;
    }
    if (subTab === "feed") loadFeed();
    else if (subTab === "recommend") loadRecommend();
    else if (subTab === "topics") {
      void loadTopics();
      setTopicFeedReloadSeq((n) => n + 1);
    } else loadNotifications();
  }

  return (
    <div className="view-shell">
      <ViewToolbar
        title="即刻"
        subtitle={account?.screen_name}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onTitleClick={scrollToTop}
        center={
          account ? (
            <div className="mac-segmented" role="tablist" aria-label="即刻视图">
              <button
                type="button"
                role="tab"
                aria-selected={subTab === "feed"}
                className={subTab === "feed" ? "active" : ""}
                onClick={() => switchTab("feed")}
              >
                关注
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === "recommend"}
                className={subTab === "recommend" ? "active" : ""}
                onClick={() => switchTab("recommend")}
              >
                推荐
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === "topics"}
                className={subTab === "topics" ? "active" : ""}
                onClick={() => switchTab("topics")}
              >
                圈子
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === "notifications"}
                className={subTab === "notifications" ? "active" : ""}
                onClick={() => switchTab("notifications")}
              >
                通知{notifs.length > 0 ? ` (${notifs.length})` : ""}
              </button>
            </div>
          ) : undefined
        }
        right={
          <>
            {account && (
              <button
                type="button"
                className="toolbar-icon-btn"
                onClick={() => setTopicOverlay({ mode: "search" })}
                title="搜索并浏览圈子"
              >
                <IconTag size={15} />
              </button>
            )}
            {account && onOpenCompose && (
              <button
                type="button"
                className="toolbar-icon-btn"
                onClick={onOpenCompose}
                title="发即刻动态 (⌘N)"
              >
                <IconCompose size={16} />
              </button>
            )}
            <button
              type="button"
              className={`toolbar-icon-btn ${isBusy ? "spinning" : ""}`}
              onClick={refreshActive}
              disabled={isBusy}
              title="刷新 (⌘R)"
            >
              <IconRefresh size={15} />
            </button>
          </>
        }
      />

      <div className="view-scroll" ref={scrollRef}>
        <div className={`jike-view ${subTab === "topics" ? "is-topics-tab" : ""}`}>
          {loadingAccount && (
            <div className="hint-center">正在同步即刻账号与动态…</div>
          )}

          {!loadingAccount && !account && (
            <div className="jike-empty-card card">
              <div className="jike-logo-badge">即刻 Jike</div>
              <h3>登录即刻</h3>
              <p className="jike-empty-tip">
                {jikeLoggingIn
                  ? "登录窗口已打开，请用即刻 App 扫描二维码，完成后这里会自动刷新。"
                  : "打开即刻 App 扫一扫即可登录，凭据只保存在这台 Mac 上。"}
              </p>
              <div className="jike-empty-actions">
                <button className="primary" disabled={jikeLoggingIn} onClick={handleJikeLogin}>
                  {jikeLoggingIn ? "等待扫码…" : "扫码登录"}
                </button>
                {jikeLoggingIn ? (
                  <button onClick={handleJikeLogin}>显示登录窗口</button>
                ) : (
                  <button onClick={loadAccount}>重新检测</button>
                )}
              </div>
              <p className="jike-empty-foot">已用 jike-cli 登录过的账号会被自动识别</p>
            </div>
          )}

          {!loadingAccount && account && subTab === "feed" && (
            <>
              {feedError && (
                <div className="error card">
                  <span className="error-text">{feedError}</span>
                  <button className="retry-btn" onClick={loadFeed}>
                    重试
                  </button>
                </div>
              )}

              {loadingFeed && posts.length === 0 && (
                <div className="hint-center">正在加载即刻动态…</div>
              )}

              <div className="jike-posts-list">
                {posts.map((p) => (
                  <div
                    key={p.id}
                    id={`jike-post-${p.id}`}
                    className={focusedPostId === p.id ? "jike-focused-target" : ""}
                  >
                    <JikePostCard
                      p={p}
                      onToast={onToast}
                      onOpenUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                      onOpenTopic={(tid, tname) =>
                        setTopicOverlay({ mode: "feed", topicId: tid, topicName: tname })
                      }
                      initialExpandComments={focusedPostId === p.id}
                    />
                  </div>
                ))}

                <div ref={sentinelRef} className="scroll-sentinel">
                  {loadingMore && <div className="hint-center">正在加载更多动态…</div>}
                  {!nextKey && posts.length > 0 && (
                    <div className="history-end">已浏览全部即刻动态</div>
                  )}
                </div>
              </div>
            </>
          )}

          {!loadingAccount && account && subTab === "recommend" && (
            <>
              {recError && (
                <div className="error card">
                  <span className="error-text">{recError}</span>
                  <button className="retry-btn" onClick={loadRecommend}>
                    重试
                  </button>
                </div>
              )}

              {loadingRec && recPosts.length === 0 && (
                <div className="hint-center">正在加载即刻推荐动态…</div>
              )}

              {!loadingRec && !recError && recPosts.length === 0 && (
                <div className="hint-center">暂时没有推荐内容，点右上角刷新试试</div>
              )}

              <div className="jike-posts-list">
                {recPosts.map((p) => (
                  <div key={`rec-${p.id}`}>
                    <JikePostCard
                      p={p}
                      onToast={onToast}
                      onOpenUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                      onOpenTopic={(tid, tname) =>
                        setTopicOverlay({ mode: "feed", topicId: tid, topicName: tname })
                      }
                    />
                  </div>
                ))}

                <div ref={recSentinelRef} className="scroll-sentinel">
                  {loadingMoreRec && <div className="hint-center">正在加载更多推荐…</div>}
                  {!recNextKey && recPosts.length > 0 && (
                    <div className="history-end">暂时没有更多推荐，按 ⌘R 换一批</div>
                  )}
                </div>
              </div>
            </>
          )}

          {!loadingAccount && account && subTab === "topics" && (
            <div className="jike-topics-view">
              {loadingTopics && subscribedTopics.length === 0 ? (
                <div className="hint-center">正在同步线上收藏圈子…</div>
              ) : subscribedTopics.length === 0 ? (
                <div className="jike-empty-card card">
                  <div className="jike-logo-badge">我的圈子</div>
                  <h3>还没有收藏的圈子</h3>
                  <p className="jike-empty-tip">
                    搜索并加入感兴趣的即刻圈子，会自动与即刻线上同步，并支持原地刷列表与照片流。
                  </p>
                  <div className="jike-empty-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => setTopicOverlay({ mode: "search" })}
                    >
                      找圈子
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* 我的圈子药丸栏：多行流式换行 + 默认折叠 2 行 + 右侧固定展开与找圈子 */}
                  <div className={`jike-topics-bar ${topicsExpanded ? "is-expanded" : ""}`}>
                    <div className="jike-topics-bar-main">
                      {topicsExpanded && subscribedTopics.length > 10 && (
                        <div className="jike-topics-filter">
                          <IconSearch size={12} />
                          <input
                            type="text"
                            value={topicFilter}
                            onChange={(e) => setTopicFilter(e.target.value)}
                            placeholder={`筛选已收藏圈子（共 ${subscribedTopics.length}${topicsNextKey ? "+" : ""} 个）…`}
                          />
                          {topicFilter && (
                            <button
                              type="button"
                              className="jike-topics-filter-clear"
                              onClick={() => setTopicFilter("")}
                              title="清空筛选"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      )}
                      <div
                        ref={topicsStripRef}
                        className={`jike-topics-strip ${topicsExpanded ? "is-expanded" : ""}`}
                        role="tablist"
                        aria-label="我的圈子"
                      >
                        {visibleTopics.map((t) => {
                          const active = selectedTopic?.id === t.id;
                          const pinned = Boolean(t.in_shortcuts || shortcutIds.has(t.id));
                          return (
                            <button
                              key={t.id}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              className={`jike-topic-pill ${active ? "active" : ""} ${
                                pinned ? "is-pinned" : ""
                              }`}
                              onClick={() => setSelectedTopicId(t.id)}
                              onContextMenu={(e) => handleTopicPillContextMenu(e, t)}
                              title={`${t.content}${pinned ? "（置顶常用）" : ""} · 右键可置顶或取消收藏`}
                            >
                              {t.thumbnail_url ? (
                                <img
                                  src={t.thumbnail_url}
                                  alt=""
                                  className="jike-topic-pill-icon"
                                  referrerPolicy="no-referrer"
                                  onError={(e) => {
                                    (e.currentTarget as HTMLImageElement).style.display = "none";
                                  }}
                                />
                              ) : (
                                <span className="jike-topic-pill-fallback">
                                  <IconTag size={11} />
                                </span>
                              )}
                              <span className="jike-topic-pill-name">{t.content}</span>
                              {pinned && (
                                <IconStar
                                  size={10}
                                  filled
                                  className="topic-pill-star"
                                />
                              )}
                            </button>
                          );
                        })}

                        {visibleTopics.length === 0 && topicFilter.trim() && (
                          <span className="jike-topics-filter-empty">
                            没有匹配「{topicFilter.trim()}」的圈子
                          </span>
                        )}

                        {topicsNextKey && (topicsExpanded || !topicsOverflow) && (
                          <button
                            type="button"
                            className="jike-topic-pill jike-topic-pill-util"
                            onClick={() => void loadMoreTopics()}
                            disabled={loadingMoreTopics}
                          >
                            {loadingMoreTopics ? "加载中…" : "加载更多"}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="jike-topics-actions">
                      {(topicsOverflow || topicsExpanded || Boolean(topicsNextKey)) && (
                        <button
                          type="button"
                          className={`jike-topic-pill jike-topic-pill-toggle ${
                            topicsExpanded ? "active" : ""
                          }`}
                          onClick={() => {
                            setTopicsExpanded((v) => {
                              if (v) setTopicFilter("");
                              return !v;
                            });
                          }}
                          title={topicsExpanded ? "收起圈子列表" : "展开查看全部圈子"}
                        >
                          <span>
                            {topicsExpanded
                              ? "收起"
                              : `全部 ${subscribedTopics.length}${topicsNextKey ? "+" : ""}`}
                          </span>
                          <IconChevronDown
                            size={12}
                            className={`jike-topics-chevron ${topicsExpanded ? "rotated" : ""}`}
                          />
                        </button>
                      )}
                      <button
                        type="button"
                        className="jike-topic-pill jike-topic-pill-add"
                        onClick={() => setTopicOverlay({ mode: "search" })}
                        title="搜索并收藏更多即刻圈子"
                      >
                        <IconPlus size={12} />
                        <span>找圈子</span>
                      </button>
                    </div>
                  </div>

                  {/* 原地内嵌圈子动态流（精选/广场 + 列表/照片流） */}
                  {selectedTopic && (
                    <TopicFeedView
                      embedded
                      topicId={selectedTopic.id}
                      topicName={selectedTopic.content}
                      initialTopic={selectedTopic}
                      reloadSeq={topicFeedReloadSeq}
                      onToast={onToast}
                      onOpenUrl={onOpenUrl}
                      onOpenLightbox={onOpenLightbox}
                      onOpenTopic={(tid, tname) =>
                        setTopicOverlay({ mode: "feed", topicId: tid, topicName: tname })
                      }
                    />
                  )}
                </>
              )}
            </div>
          )}

          {!loadingAccount && account && subTab === "notifications" && (
            <div className="jike-notifs-list card">
              {loadingNotifs && notifs.length === 0 && (
                <div className="hint-center">正在同步通知…</div>
              )}
              {!loadingNotifs && notifs.length === 0 && (
                <div className="hint-center">暂无新的通知呢～</div>
              )}
              {notifs.map((n) => (
                <div
                  key={n.id}
                  className={`jike-notif-item ${n.target_id ? "clickable-notif" : ""}`}
                  onClick={() => handleNotificationClick(n)}
                  title={n.target_id ? "点击查看关联动态" : undefined}
                >
                  <img
                    src={n.user_avatar || DEFAULT_AVATAR}
                    alt=""
                    className="jike-notif-avatar"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = DEFAULT_AVATAR;
                    }}
                  />
                  <div className="jike-notif-body">
                    <div className="jike-notif-title">
                      <b>{n.user_name}</b> {n.content}
                    </div>
                    {n.reference_content && (
                      <div className="jike-notif-ref">“{n.reference_content}”</div>
                    )}
                    <div className="jike-notif-time">{prettyTime(n.created_at)}</div>
                  </div>
                  {n.target_id && <div className="notif-arrow">›</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 圈子浮层：搜索 / 圈内动态 */}
      {topicOverlay?.mode === "search" && (
        <TopicSearchView
          subscribedTopics={subscribedTopics}
          onToast={onToast}
          onClose={() => setTopicOverlay(null)}
          onOpenTopic={(tid, tname) =>
            setTopicOverlay({ mode: "feed", topicId: tid, topicName: tname })
          }
          onOpenUrl={onOpenUrl}
        />
      )}
      {topicOverlay?.mode === "feed" && (
        <TopicFeedView
          topicId={topicOverlay.topicId}
          topicName={topicOverlay.topicName}
          initialTopic={subscribedTopics.find((t) => t.id === topicOverlay.topicId)}
          onToast={onToast}
          onClose={() => setTopicOverlay(null)}
          onOpenUrl={onOpenUrl}
          onOpenLightbox={onOpenLightbox}
          onOpenTopic={(tid, tname) =>
            setTopicOverlay({ mode: "feed", topicId: tid, topicName: tname })
          }
        />
      )}
    </div>
  );
}
