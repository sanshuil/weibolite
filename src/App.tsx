import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, imgProxy } from "./lib/api";
import type { AgentStatus, UserBrief } from "./lib/types";
import {
  applyPreferencesToDom,
  loadPreferences,
  savePreferences,
  type ThemeMode,
  type UiPreferences,
} from "./lib/preferences";
import { subscribeContextMenu } from "./lib/contextMenuBus";
import ComposeSheet, { type ComposeTarget } from "./components/ComposeSheet";
import ContextMenu, { type ContextMenuState } from "./components/ContextMenu";
import {
  IconChats,
  IconJike,
  IconMonitor,
  IconMoon,
  IconSearch,
  IconSettings,
  IconSidebar,
  IconSun,
  IconTimeline,
  IconUser,
} from "./components/Icons";
import Lightbox, { type LightboxState } from "./components/Lightbox";
import Chats from "./views/Chats";
import DetailView from "./views/DetailView";
import JikeDetailView from "./views/JikeDetailView";
import JikeView from "./views/JikeView";
import ProfileView from "./views/ProfileView";
import Search from "./views/Search";
import Settings from "./views/Settings";
import Timeline from "./views/Timeline";
import "./App.css";
import "./styles/macos-native.css";

type Tab = "timeline" | "search" | "chats" | "jike" | "settings";

export default function App() {
  const [prefs, setPrefs] = useState<UiPreferences>(() => {
    const initial = loadPreferences();
    applyPreferencesToDom(initial);
    return initial;
  });

  const [tab, setTab] = useState<Tab>("timeline");
  const tabRef = useRef<Tab>("timeline");
  tabRef.current = tab;

  // Tab 首次访问懒挂载、切走后保活，保留聊天记录/搜索/滚动位置
  const [mountedTabs, setMountedTabs] = useState<Record<Tab, boolean>>({
    timeline: true,
    search: false,
    chats: false,
    jike: false,
    settings: false,
  });

  const [windowFocused, setWindowFocused] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hasFocus() : true
  );
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // 全局发动态 Sheet
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTarget, setComposeTarget] = useState<ComposeTarget>("weibo");

  // 全局自定义右键菜单
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // 全局统一 Portal 图片灯箱
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  // 用户主页浮层
  const [profileUid, setProfileUid] = useState<string | null>(null);

  // 单条微博正文详情浮层
  const [detailId, setDetailId] = useState<string | null>(null);

  // 单条即刻动态站内详情浮层
  const [jikeDetail, setJikeDetail] = useState<{ id: string; postType?: string | null } | null>(
    null
  );

  // 话题搜索种子（点 #话题# 跳到搜索页自动搜）
  const [searchSeed, setSearchSeed] = useState("");
  const [seedSeq, setSeedSeq] = useState(0);

  // 导航栏未读数（群聊私信）
  const [chatUnread, setChatUnread] = useState(0);

  // 按视图独立的刷新序号（⌘R 或发动态后仅刷新相关视图）
  const [timelineReloadSeq, setTimelineReloadSeq] = useState(0);
  const [searchReloadSeq, setSearchReloadSeq] = useState(0);
  const [chatsReloadSeq, setChatsReloadSeq] = useState(0);
  const [jikeReloadSeq, setJikeReloadSeq] = useState(0);

  // Agent 运行状态与当前登录微博用户
  const [agentStat, setAgentStat] = useState<AgentStatus | null>(null);
  const [currentUser, setCurrentUser] = useState<UserBrief | null>(null);

  const updatePrefs = useCallback((patch: Partial<UiPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePreferences(next);
      return next;
    });
  }, []);

  const cycleTheme = useCallback(() => {
    setPrefs((prev) => {
      const isCurrentlyDark =
        prev.theme === "dark" ||
        (prev.theme === "system" &&
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-color-scheme: dark)").matches);
      const nextTheme: ThemeMode = isCurrentlyDark ? "light" : "dark";
      const next = { ...prev, theme: nextTheme };
      savePreferences(next);
      return next;
    });
  }, []);

  const toggleSidebar = useCallback(() => {
    setPrefs((prev) => {
      const next = { ...prev, sidebarCollapsed: !prev.sidebarCollapsed };
      savePreferences(next);
      return next;
    });
  }, []);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  const switchTab = useCallback((next: Tab) => {
    setTab(next);
    setMountedTabs((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
  }, []);

  const openCompose = useCallback((defaultTarget?: ComposeTarget) => {
    setComposeTarget(
      defaultTarget ?? (tabRef.current === "jike" ? "jike" : "weibo")
    );
    setComposeOpen(true);
  }, []);

  const reloadTimeline = useCallback(() => {
    setTimelineReloadSeq((n) => n + 1);
  }, []);

  const refreshCurrentTab = useCallback(() => {
    const cur = tabRef.current;
    if (cur === "timeline") setTimelineReloadSeq((n) => n + 1);
    else if (cur === "search") setSearchReloadSeq((n) => n + 1);
    else if (cur === "chats") setChatsReloadSeq((n) => n + 1);
    else if (cur === "jike") setJikeReloadSeq((n) => n + 1);
  }, []);

  // 窗口激活/失焦状态同步（侧边栏失焦变中性灰）
  useEffect(() => {
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // 订阅全局右键菜单事件
  useEffect(() => subscribeContextMenu(setContextMenu), []);

  // 统一执行菜单/快捷键动作（带 120ms 防重入，避免原生菜单与 DOM keydown 双触发）
  const lastActionRef = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const dispatchAction = useCallback(
    (actionId: string) => {
      const now = Date.now();
      if (
        lastActionRef.current.id === actionId &&
        now - lastActionRef.current.at < 120
      ) {
        return;
      }
      lastActionRef.current = { id: actionId, at: now };

      switch (actionId) {
        case "open-settings":
          switchTab("settings");
          break;
        case "compose":
          openCompose();
          break;
        case "refresh":
          refreshCurrentTab();
          break;
        case "toggle-sidebar":
          toggleSidebar();
          break;
        case "tab-timeline":
          switchTab("timeline");
          break;
        case "tab-search":
          switchTab("search");
          break;
        case "tab-chats":
          switchTab("chats");
          break;
        case "tab-jike":
          switchTab("jike");
          break;
        case "focus-search":
          if (tabRef.current === "chats") {
            window.dispatchEvent(new CustomEvent("weibolite:focus-chat-search"));
          } else {
            switchTab("search");
            setTimeout(() => {
              window.dispatchEvent(new CustomEvent("weibolite:focus-discover-search"));
            }, 40);
          }
          break;
      }
    },
    [switchTab, openCompose, refreshCurrentTab, toggleSidebar]
  );

  // 监听原生 macOS 菜单事件
  useEffect(() => {
    const un = listen<string>("menu-action", (e) => {
      if (typeof e.payload === "string") {
        dispatchAction(e.payload);
      }
    });
    return () => {
      un.then((f) => f());
    };
  }, [dispatchAction]);

  // 前端全局键盘流兜底（⌘1-4 / ⌘, / ⌘N / ⌘R / ⌘F / ⌥⌘S / ⌘[ 返回）
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!e.metaKey && !e.ctrlKey) return;
      const key = e.key.toLowerCase();
      if (e.altKey && key === "s") {
        e.preventDefault();
        dispatchAction("toggle-sidebar");
        return;
      }
      if (e.altKey || e.shiftKey) return;

      if (key === "1") {
        e.preventDefault();
        dispatchAction("tab-timeline");
      } else if (key === "2") {
        e.preventDefault();
        dispatchAction("tab-search");
      } else if (key === "3") {
        e.preventDefault();
        dispatchAction("tab-chats");
      } else if (key === "4") {
        e.preventDefault();
        dispatchAction("tab-jike");
      } else if (key === ",") {
        e.preventDefault();
        dispatchAction("open-settings");
      } else if (key === "n") {
        e.preventDefault();
        dispatchAction("compose");
      } else if (key === "r") {
        e.preventDefault();
        dispatchAction("refresh");
      } else if (key === "f") {
        e.preventDefault();
        dispatchAction("focus-search");
      } else if (key === "[") {
        if (detailId) {
          e.preventDefault();
          setDetailId(null);
        } else if (profileUid) {
          e.preventDefault();
          setProfileUid(null);
        } else if (composeOpen) {
          e.preventDefault();
          setComposeOpen(false);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatchAction, detailId, profileUid, composeOpen]);

  useEffect(() => {
    if (toastMsg) {
      const t = setTimeout(() => setToastMsg(null), 3200);
      return () => clearTimeout(t);
    }
  }, [toastMsg]);

  const refreshAgentStatus = useCallback(async () => {
    try {
      const st = await api.agentStatus();
      setAgentStat(st);
    } catch {
      // ignore
    }
  }, []);

  const refreshCurrentUser = useCallback(async () => {
    try {
      const u = await api.getCurrentUser();
      setCurrentUser(u);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    refreshAgentStatus();
    refreshCurrentUser();
  }, [refreshAgentStatus, refreshCurrentUser]);

  /** 按 uid 打开用户主页 */
  const openUserProfile = useCallback((uid: string) => {
    if (uid) setProfileUid(uid);
  }, []);

  /** 按昵称解析 uid 后打开主页（@提及 / 评论者只有昵称） */
  const openUserByName = useCallback(
    async (name: string) => {
      const clean = name.replace(/^@/, "").trim();
      if (!clean) return;
      try {
        const uid = await api.resolveUser(clean);
        if (uid) {
          setProfileUid(uid);
        } else {
          toast("没找到这个用户喵～");
        }
      } catch (e) {
        toast(`打开主页失败：${e}`);
      }
    },
    [toast]
  );

  /** 点 #话题#：切到搜索页并自动搜索 */
  const openTopic = useCallback(
    (topic: string) => {
      const clean = topic.replace(/^#|#$/g, "").trim();
      if (!clean) return;
      setSearchSeed(clean);
      setSeedSeq((n) => n + 1);
      switchTab("search");
    },
    [switchTab]
  );

  /** 点击链接时的全局智能分发（短链解析 / 站内微博详情 / 站内即刻详情 / 用户主页 / 话题 / 外链） */
  const handleOpenUrl = useCallback(
    async (rawUrl: string) => {
      if (!rawUrl) return;
      // 即刻原动态链接直接在 app 内打开详情浮层
      const jikeMatch = rawUrl.match(
        /^https?:\/\/(?:web|m)\.okjike\.com\/(?:originalPost|reposts?)\/([A-Za-z0-9]+)/i
      );
      if (jikeMatch) {
        setJikeDetail({ id: jikeMatch[1], postType: null });
        return;
      }
      try {
        const res = await api.resolveLink(rawUrl);
        if (res.type === "WeiboStatus") {
          setDetailId(res.payload.id);
        } else if (res.type === "WeiboUser") {
          if (res.payload.uid) {
            openUserProfile(res.payload.uid);
          } else if (res.payload.name) {
            openUserByName(res.payload.name);
          }
        } else if (res.type === "WeiboTopic") {
          openTopic(res.payload.topic);
        } else {
          await api.openExternal(res.payload.url || rawUrl);
        }
      } catch (e) {
        api.openExternal(rawUrl).catch(() => {
          toast(`打开链接失败：${e}`);
        });
      }
    },
    [openUserProfile, openUserByName, openTopic, toast]
  );

  /** 屏蔽 WKWebView 默认右键 Reload，仅在输入框或有文字选区时放行系统复制粘贴菜单 */
  const handleRootContextMenu = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }
    const sel = window.getSelection()?.toString();
    if (sel && sel.trim().length > 0) {
      return;
    }
    e.preventDefault();
  }, []);

  const sidebarCollapsed = prefs.sidebarCollapsed;

  return (
    <div
      className={`app-layout ${windowFocused ? "" : "window-inactive"} ${
        sidebarCollapsed ? "sidebar-collapsed" : ""
      }`}
      onContextMenu={handleRootContextMenu}
    >
      {/* 原生 macOS 毛玻璃侧边栏（Source List） */}
      <nav className="app-nav" aria-label="主导航">
        <div className="nav-topbar" data-tauri-drag-region>
          <button
            type="button"
            className="toolbar-icon-btn nav-collapse-btn"
            onClick={toggleSidebar}
            title="隐藏侧边栏 (⌥⌘S)"
          >
            <IconSidebar size={16} />
          </button>
        </div>

        <div className="nav-scroll">
          <div className="nav-group">
            <div className="nav-section-title">浏览</div>
            <button
              type="button"
              className={`nav-btn ${tab === "timeline" ? "active" : ""}`}
              onClick={() => switchTab("timeline")}
              title="时间线 (⌘1)"
            >
              <span className="icon">
                <IconTimeline size={16} />
              </span>
              <span className="label">时间线</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${tab === "search" ? "active" : ""}`}
              onClick={() => switchTab("search")}
              title="发现与搜索 (⌘2)"
            >
              <span className="icon">
                <IconSearch size={16} />
              </span>
              <span className="label">发现搜索</span>
            </button>
            <button
              type="button"
              className={`nav-btn ${tab === "jike" ? "active" : ""}`}
              onClick={() => switchTab("jike")}
              title="即刻 (⌘4)"
            >
              <span className="icon">
                <IconJike size={16} />
              </span>
              <span className="label">即刻</span>
            </button>
          </div>

          <div className="nav-group">
            <div className="nav-section-title">互动</div>
            <button
              type="button"
              className={`nav-btn ${tab === "chats" ? "active" : ""}`}
              onClick={() => switchTab("chats")}
              title="群聊与私信 (⌘3)"
            >
              <span className="icon">
                <IconChats size={16} />
              </span>
              <span className="label">群聊私信</span>
              {chatUnread > 0 && (
                <span className="nav-badge">
                  {chatUnread > 99 ? "99+" : chatUnread}
                </span>
              )}
            </button>
          </div>

          <div className="nav-group">
            <div className="nav-section-title">通用</div>
            <button
              type="button"
              className={`nav-btn ${tab === "settings" ? "active" : ""}`}
              onClick={() => switchTab("settings")}
              title="设置 (⌘,)"
            >
              <span className="icon">
                <IconSettings size={16} />
              </span>
              <span className="label">设置</span>
            </button>
          </div>
        </div>

        <div className="nav-foot">
          <div className="nav-foot-utils">
            <button
              type="button"
              className="nav-util-btn"
              onClick={cycleTheme}
              title={
                prefs.theme === "dark"
                  ? "当前深色模式 · 点击切回浅色"
                  : prefs.theme === "light"
                    ? "当前浅色模式 · 点击切换深色"
                    : "跟随系统外观 · 点击切换深色/浅色"
              }
            >
              {prefs.theme === "dark" ? (
                <IconSun size={14} />
              ) : prefs.theme === "light" ? (
                <IconMoon size={14} />
              ) : (
                <IconMonitor size={14} />
              )}
              <span>
                {prefs.theme === "dark"
                  ? "浅色"
                  : prefs.theme === "light"
                    ? "深色"
                    : "自动"}
              </span>
            </button>
            {agentStat?.enabled && (
              <div
                className="agent-indicator"
                title={`本机 Agent HTTP / JSON-RPC 服务运行于端口 ${agentStat.port}`}
              >
                <span className="pulse-dot" />
                <span>:{agentStat.port}</span>
              </div>
            )}
          </div>

          <button
            type="button"
            className="nav-user-card"
            onClick={() => {
              if (currentUser?.uid) {
                openUserProfile(currentUser.uid);
              } else {
                switchTab("settings");
              }
            }}
            title={
              currentUser?.uid
                ? `${currentUser.screen_name} (UID ${currentUser.uid}) · 点击查看个人主页`
                : "点击前往设置配置微博登录凭证"
            }
          >
            <div className="nav-user-avatar-wrap">
              {currentUser?.avatar ? (
                <img
                  className="nav-user-avatar"
                  src={imgProxy(currentUser.avatar)}
                  alt={currentUser.screen_name}
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="nav-user-avatar-fallback">
                  <IconUser size={15} />
                </span>
              )}
              <span
                className={`nav-user-dot ${currentUser?.uid ? "online" : "offline"}`}
              />
            </div>
            <div className="nav-user-meta">
              <div className="nav-user-name">
                {currentUser?.screen_name || "未连接微博"}
              </div>
              <div className="nav-user-sub">
                {currentUser?.uid ? "已连接真实微博" : "点击配置 Cookie"}
              </div>
            </div>
          </button>
        </div>
      </nav>

      {/* 主界面内容（懒挂载 + 保活，切换 Tab 保留状态与滚动位置） */}
      <main className="app-content">
        {mountedTabs.timeline && (
          <div className={`tab-pane ${tab === "timeline" ? "active" : "hidden"}`}>
            <Timeline
              onToast={toast}
              onOpenUser={openUserProfile}
              onOpenUserByName={openUserByName}
              onOpenTopic={openTopic}
              onOpenUrl={handleOpenUrl}
              onOpenLightbox={setLightbox}
              reloadSeq={timelineReloadSeq}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              onOpenCompose={() => openCompose("weibo")}
            />
          </div>
        )}

        {mountedTabs.search && (
          <div className={`tab-pane ${tab === "search" ? "active" : "hidden"}`}>
            <Search
              onToast={toast}
              seed={searchSeed}
              seedSeq={seedSeq}
              reloadSeq={searchReloadSeq}
              onOpenUser={openUserProfile}
              onOpenUserByName={openUserByName}
              onOpenTopic={openTopic}
              onOpenUrl={handleOpenUrl}
              onOpenLightbox={setLightbox}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              onOpenCompose={() => openCompose("weibo")}
            />
          </div>
        )}

        {mountedTabs.chats && (
          <div
            className={`tab-pane tab-pane-chats ${tab === "chats" ? "active" : "hidden"}`}
          >
            <Chats
              onToast={toast}
              onUnreadChange={setChatUnread}
              onOpenUrl={handleOpenUrl}
              onOpenUser={openUserProfile}
              onOpenUserByName={openUserByName}
              onOpenLightbox={setLightbox}
              reloadSeq={chatsReloadSeq}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              currentUser={currentUser}
              chatListWidth={prefs.chatListWidth}
              onChatListWidthChange={(w) => updatePrefs({ chatListWidth: w })}
              mutedSystemKinds={prefs.mutedSystemKinds}
              onMutedSystemKindsChange={(kinds) =>
                updatePrefs({ mutedSystemKinds: kinds })
              }
              pinnedChatIds={prefs.pinnedChatIds}
              onPinnedChatIdsChange={(ids) => updatePrefs({ pinnedChatIds: ids })}
              mutedChatIds={prefs.mutedChatIds}
              onMutedChatIdsChange={(ids) => updatePrefs({ mutedChatIds: ids })}
              inspectorOpen={prefs.chatInspectorOpen}
              onInspectorOpenChange={(open) =>
                updatePrefs({ chatInspectorOpen: open })
              }
              dismissedBanners={prefs.dismissedBanners}
              onDismissedBannersChange={(map) =>
                updatePrefs({ dismissedBanners: map })
              }
            />
          </div>
        )}

        {mountedTabs.jike && (
          <div className={`tab-pane ${tab === "jike" ? "active" : "hidden"}`}>
            <JikeView
              onToast={toast}
              onOpenUrl={handleOpenUrl}
              onOpenLightbox={setLightbox}
              reloadSeq={jikeReloadSeq}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              onOpenCompose={() => openCompose("jike")}
            />
          </div>
        )}

        {tab === "settings" && (
          <div className="tab-pane active">
            <Settings
              onToast={toast}
              prefs={prefs}
              onUpdatePrefs={updatePrefs}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={toggleSidebar}
              onConfigUpdated={() => {
                reloadTimeline();
                refreshAgentStatus();
                refreshCurrentUser();
              }}
            />
          </div>
        )}
      </main>

      {/* 用户主页浮层 */}
      {profileUid && (
        <ProfileView
          uid={profileUid}
          onClose={() => setProfileUid(null)}
          onToast={toast}
          onOpenUser={openUserProfile}
          onOpenUserByName={openUserByName}
          onOpenTopic={openTopic}
          onOpenUrl={handleOpenUrl}
          onOpenLightbox={setLightbox}
          onFollowChange={reloadTimeline}
        />
      )}

      {/* 微博单条正文详情浮层 */}
      {detailId && (
        <DetailView
          id={detailId}
          onClose={() => setDetailId(null)}
          onToast={toast}
          onOpenUser={openUserProfile}
          onOpenUserByName={openUserByName}
          onOpenTopic={openTopic}
          onOpenUrl={handleOpenUrl}
          onOpenLightbox={setLightbox}
        />
      )}

      {/* 即刻单条动态站内详情浮层 */}
      {jikeDetail && (
        <JikeDetailView
          id={jikeDetail.id}
          postType={jikeDetail.postType}
          onClose={() => setJikeDetail(null)}
          onToast={toast}
          onOpenUrl={handleOpenUrl}
          onOpenLightbox={setLightbox}
          onOpenTopic={(tid, tname) => {
            setJikeDetail(null);
            switchTab("jike");
            window.dispatchEvent(
              new CustomEvent("jike-open-topic", { detail: { topicId: tid, topicName: tname } })
            );
          }}
        />
      )}

      {/* 全局 macOS 发动态 Sheet */}
      <ComposeSheet
        open={composeOpen}
        defaultTarget={composeTarget}
        onClose={() => setComposeOpen(false)}
        onToast={toast}
        onPublished={(target) => {
          reloadTimeline();
          if (target === "jike") {
            setJikeReloadSeq((n) => n + 1);
          }
        }}
      />

      {/* 全局 macOS 右键上下文菜单 */}
      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      {/* 全局统一 Portal 图片灯箱 */}
      <Lightbox
        state={lightbox}
        onClose={() => setLightbox(null)}
        onToast={toast}
      />

      {/* 全局 Toast 通知 */}
      {toastMsg && (
        <div className="global-toast" role="status">
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}
