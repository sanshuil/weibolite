import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { IconCompose, IconRefresh, IconTag } from "../components/Icons";
import JikePostCard from "../components/JikePostCard";
import type { LightboxState } from "../components/Lightbox";
import ViewToolbar from "../components/ViewToolbar";
import { TopicFeedView, TopicSearchView } from "./TopicFeedView";
import { api, prettyTime } from "../lib/api";
import type { JikeAccount, JikeNotificationItem, JikePostItem } from "../lib/types";

const DEFAULT_AVATAR =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='50' fill='%233a3a3c'/%3E%3Ccircle cx='50' cy='38' r='18' fill='%238e8e93'/%3E%3Cpath d='M22 82 C22 64 36 58 50 58 C64 58 78 64 78 82 Z' fill='%238e8e93'/%3E%3C/svg%3E";

interface Props {
  onToast: (msg: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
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

  const [subTab, setSubTab] = useState<"feed" | "recommend" | "notifications">("feed");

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
      loadAccount();
    });
    return () => {
      un.then((f) => f());
      unChanged.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    else loadNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq]);

  async function loadAccount() {
    setLoadingAccount(true);
    try {
      const acc = await api.jikeGetAccount();
      setAccount(acc);
      if (acc) {
        loadFeed();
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

  function switchTab(t: "feed" | "recommend" | "notifications") {
    setSubTab(t);
    if (t === "recommend" && recPosts.length === 0) {
      loadRecommend();
    } else if (t === "notifications" && notifs.length === 0) {
      loadNotifications();
    }
  }

  const isBusy =
    (subTab === "feed" && loadingFeed) ||
    (subTab === "recommend" && loadingRec) ||
    (subTab === "notifications" && loadingNotifs);

  function refreshActive() {
    if (!account) {
      loadAccount();
      return;
    }
    if (subTab === "feed") loadFeed();
    else if (subTab === "recommend") loadRecommend();
    else loadNotifications();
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
        <div className="jike-view">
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
