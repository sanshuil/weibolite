import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  IconCheck,
  IconHistory,
  IconKey,
  IconMonitor,
  IconMoon,
  IconServer,
  IconShield,
  IconSun,
} from "../components/Icons";
import ViewToolbar from "../components/ViewToolbar";
import { api } from "../lib/api";
import type { DensityMode, ThemeMode, UiPreferences } from "../lib/preferences";
import type { AgentStatus, ArchiveStats, Config } from "../lib/types";

interface Props {
  onToast: (msg: string) => void;
  onConfigUpdated: () => void;
  prefs: UiPreferences;
  onUpdatePrefs: (patch: Partial<UiPreferences>) => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

export default function Settings({
  onToast,
  onConfigUpdated,
  prefs,
  onUpdatePrefs,
  sidebarCollapsed,
  onToggleSidebar,
}: Props) {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [agentStat, setAgentStat] = useState<AgentStatus | null>(null);
  const [archiveStat, setArchiveStat] = useState<ArchiveStats | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showCookieEditor, setShowCookieEditor] = useState(false);
  const [cookieCheck, setCookieCheck] = useState<{
    ok: boolean;
    uid: string;
    error: string;
    keys: string[];
  } | null>(null);

  async function loadData() {
    try {
      const c = await api.getConfig();
      setCfg(c);
      const stat = await api.agentStatus();
      setAgentStat(stat);
      try {
        const cc = await api.checkCookie();
        setCookieCheck(cc);
      } catch {
        setCookieCheck(null);
      }
      try {
        const as = await api.getArchiveStats();
        setArchiveStat(as);
      } catch {
        setArchiveStat(null);
      }
    } catch (e) {
      onToast(`加载配置失败：${e}`);
    }
  }

  useEffect(() => {
    loadData();
    const un = listen<{ ok: boolean; uid?: string; error?: string }>(
      "login-done",
      (e) => {
        setLoggingIn(false);
        if (e.payload.ok) {
          onToast(`微博登录成功喵～UID: ${e.payload.uid}`);
        } else {
          onToast(`登录保存失败：${e.payload.error}`);
        }
        loadData();
        onConfigUpdated();
      }
    );
    return () => {
      un.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSave() {
    if (!cfg) return;
    setSaving(true);
    try {
      await api.saveConfig(cfg);
      onToast("配置已保存喵～");
      onConfigUpdated();
      const stat = await api.agentStatus();
      setAgentStat(stat);
      const cc = await api.checkCookie();
      setCookieCheck(cc);
      if (!cc.ok) {
        onToast(`Cookie 校验未通过：${cc.error}`);
      } else {
        onToast(`Cookie 有效（UID: ${cc.uid}）`);
      }
    } catch (e) {
      onToast(`保存失败：${e}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleLogin() {
    setLoggingIn(true);
    try {
      await api.openLoginWindow();
      onToast("已打开登录窗口，登录成功后 Cookie 会自动保存～");
    } catch (e) {
      setLoggingIn(false);
      onToast(String(e));
    }
  }

  const loggedIn = Boolean(cfg?.uid);

  const themes: { id: ThemeMode; label: string; icon: React.ReactNode }[] = [
    { id: "system", label: "跟随系统", icon: <IconMonitor size={13} /> },
    { id: "light", label: "浅色", icon: <IconSun size={13} /> },
    { id: "dark", label: "深色", icon: <IconMoon size={13} /> },
  ];

  const densities: { id: DensityMode; label: string }[] = [
    { id: "compact", label: "紧凑" },
    { id: "standard", label: "标准" },
    { id: "spacious", label: "宽松" },
  ];

  return (
    <div className="view-shell">
      <ViewToolbar
        title="设置"
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        right={
          cfg && (
            <button
              type="button"
              className="primary toolbar-save-btn"
              disabled={saving}
              onClick={handleSave}
            >
              <IconCheck size={13} />
              <span>{saving ? "保存中…" : "保存配置"}</span>
            </button>
          )
        }
      />

      <div className="view-scroll">
        <div className="settings-container mac-settings">
          {/* 外观与阅读 */}
          <section className="mac-settings-group">
            <h2 className="mac-settings-heading">外观与阅读</h2>
            <div className="mac-inset-list">
              <div className="mac-setting-row">
                <div className="mac-setting-label">
                  <div className="mac-setting-title">外观模式</div>
                  <div className="mac-setting-desc">切换应用界面浅色、深色或跟随 macOS 系统</div>
                </div>
                <div className="mac-segmented">
                  {themes.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={prefs.theme === t.id ? "active" : ""}
                      onClick={() => onUpdatePrefs({ theme: t.id })}
                    >
                      {t.icon}
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="mac-setting-row">
                <div className="mac-setting-label">
                  <div className="mac-setting-title">阅读密度</div>
                  <div className="mac-setting-desc">调整信息流文字大小与卡片留白节奏</div>
                </div>
                <div className="mac-segmented">
                  {densities.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={prefs.density === d.id ? "active" : ""}
                      onClick={() => onUpdatePrefs({ density: d.id })}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {!cfg ? (
            <div className="hint-center">正在读取账号与服务配置…</div>
          ) : (
            <>
              {/* 微博账号 */}
              <section className="mac-settings-group">
                <h2 className="mac-settings-heading">
                  <IconKey size={13} />
                  <span>微博账号</span>
                </h2>
                <div className="mac-inset-list">
                  <div className="mac-setting-row">
                    <div className="mac-setting-label">
                      <div className="mac-setting-title">登录状态</div>
                      <div className="mac-setting-desc">
                        {loggedIn ? `当前已绑定 UID: ${cfg.uid}` : "尚未登录微博账号"}
                      </div>
                    </div>
                    <div className="mac-setting-control-inline">
                      <span className={`mac-status-pill ${loggedIn ? "ok" : "warn"}`}>
                        {loggedIn ? "已登录" : "未登录"}
                      </span>
                      <button
                        type="button"
                        className="primary"
                        disabled={loggingIn}
                        onClick={handleLogin}
                      >
                        {loggingIn ? "等待登录…" : "一键登录微博"}
                      </button>
                    </div>
                  </div>

                  {cookieCheck && (
                    <div className="mac-setting-row">
                      <div className="mac-setting-label">
                        <div className="mac-setting-title">会话凭证校验</div>
                        <div className="mac-setting-desc">
                          {cookieCheck.ok
                            ? `凭证有效，已联通时间线、私信与群聊（UID: ${cookieCheck.uid}）`
                            : cookieCheck.error}
                        </div>
                      </div>
                      <span className={`mac-status-pill ${cookieCheck.ok ? "ok" : "bad"}`}>
                        {cookieCheck.ok ? "正常" : "需重新登录"}
                      </span>
                    </div>
                  )}

                  <div className="mac-setting-row mac-setting-row-stack">
                    <div className="mac-setting-row-top">
                      <div className="mac-setting-label">
                        <div className="mac-setting-title">高级 · 手动编辑 Cookie</div>
                        <div className="mac-setting-desc">
                          一键登录会自动合并手机版与网页版 Cookie；仅需手工排查时展开编辑
                        </div>
                      </div>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setShowCookieEditor((v) => !v)}
                      >
                        {showCookieEditor ? "收起" : "展开编辑"}
                      </button>
                    </div>
                    {showCookieEditor && (
                      <textarea
                        className="mac-setting-textarea"
                        rows={4}
                        placeholder="SUB=...; SUBP=...; XSRF-TOKEN=...;"
                        value={cfg.cookie}
                        onChange={(e) => setCfg({ ...cfg, cookie: e.target.value })}
                      />
                    )}
                  </div>
                </div>
              </section>

              {/* 防撤回 / 本地归档 */}
              <section className="mac-settings-group">
                <h2 className="mac-settings-heading">
                  <IconShield size={13} />
                  <span>防撤回 · 本地归档</span>
                </h2>
                <div className="mac-inset-list">
                  <div className="mac-setting-row">
                    <div className="mac-setting-label">
                      <div className="mac-setting-title">后台静默巡检</div>
                      <div className="mac-setting-desc">
                        定时同步活跃会话与微博流到本地，在线时收到的消息即使被撤回、微博被秒删也能完整保留
                      </div>
                    </div>
                    <label className="mac-switch">
                      <input
                        type="checkbox"
                        checked={Boolean(cfg.archive_monitor_enabled)}
                        onChange={(e) =>
                          setCfg({
                            ...cfg,
                            archive_monitor_enabled: e.target.checked,
                          })
                        }
                      />
                      <span className="mac-switch-track" />
                    </label>
                  </div>

                  <div className="mac-setting-row">
                    <div className="mac-setting-label">
                      <div className="mac-setting-title">巡检间隔</div>
                      <div className="mac-setting-desc">
                        数值越大越省电，越小防撤回窗口越短（10–120 秒）
                      </div>
                    </div>
                    <input
                      type="number"
                      className="mac-setting-input short"
                      min={10}
                      max={120}
                      value={cfg.archive_monitor_interval_secs ?? 25}
                      onChange={(e) =>
                        setCfg({
                          ...cfg,
                          archive_monitor_interval_secs:
                            Math.min(120, Math.max(10, Number(e.target.value) || 25)),
                        })
                      }
                    />
                  </div>

                  {archiveStat && (
                    <div className="mac-setting-row">
                      <div className="mac-setting-label">
                        <div className="mac-setting-title">归档统计</div>
                        <div className="mac-setting-desc">
                          {archiveStat.archived_chats} 个会话 · {archiveStat.archived_messages}{" "}
                          条消息 · 已防撤回 {archiveStat.recalled_messages} 条 · 微博快照{" "}
                          {archiveStat.archived_weibos} 条（检测到编辑 {archiveStat.edited_weibos} 条）
                        </div>
                      </div>
                      <IconHistory size={14} className="text-muted" />
                    </div>
                  )}
                </div>
              </section>

              {/* Agent 互联服务 */}
              <section className="mac-settings-group">
                <h2 className="mac-settings-heading">
                  <IconServer size={13} />
                  <span>Agent 互联服务</span>
                </h2>
                <div className="mac-inset-list">
                  <div className="mac-setting-row">
                    <div className="mac-setting-label">
                      <div className="mac-setting-title">启用本机 Agent 服务</div>
                      <div className="mac-setting-desc">
                        通过 127.0.0.1 提供轻量 HTTP / JSON-RPC 接口给外部 Agent 调用
                      </div>
                    </div>
                    <label className="mac-switch">
                      <input
                        type="checkbox"
                        checked={cfg.agent_enabled}
                        onChange={(e) =>
                          setCfg({ ...cfg, agent_enabled: e.target.checked })
                        }
                      />
                      <span className="mac-switch-track" />
                    </label>
                  </div>

                  <div className="mac-setting-row">
                    <div className="mac-setting-label">
                      <div className="mac-setting-title">监听端口</div>
                      <div className="mac-setting-desc">修改端口后需重启应用生效</div>
                    </div>
                    <input
                      type="number"
                      className="mac-setting-input short"
                      value={cfg.agent_port}
                      onChange={(e) =>
                        setCfg({
                          ...cfg,
                          agent_port: Number(e.target.value) || 27149,
                        })
                      }
                    />
                  </div>

                  <div className="mac-setting-row">
                    <div className="mac-setting-label">
                      <div className="mac-setting-title">访问鉴权 Token</div>
                      <div className="mac-setting-desc">留空表示仅限本机回环免密调用</div>
                    </div>
                    <input
                      type="text"
                      className="mac-setting-input"
                      placeholder="可选"
                      value={cfg.agent_token}
                      onChange={(e) => setCfg({ ...cfg, agent_token: e.target.value })}
                    />
                  </div>

                  {agentStat && (
                    <div className="mac-setting-row mac-setting-row-stack">
                      <div className="agent-endpoints-inline">
                        <div>
                          <span>健康检查</span>
                          <code>{agentStat.health}</code>
                        </div>
                        <div>
                          <span>JSON-RPC</span>
                          <code>{agentStat.rpc}</code>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </>
          )}

          {/* 快捷键速查与关于 */}
          <section className="mac-settings-group">
            <h2 className="mac-settings-heading">键盘快捷键</h2>
            <div className="mac-inset-list mac-shortcuts-grid">
              <div className="mac-shortcut-item">
                <span>切换视图（时间线 / 发现 / 私信 / 即刻）</span>
                <kbd>⌘1 – ⌘4</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>发新动态（微博 / 即刻）</span>
                <kbd>⌘N</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>刷新当前视图</span>
                <kbd>⌘R</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>搜索内容 / 筛选会话</span>
                <kbd>⌘F</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>显示 / 隐藏侧边栏</span>
                <kbd>⌥⌘S</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>私信上下切换会话</span>
                <kbd>⌥↑ / ⌥↓</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>关闭浮层或返回</span>
                <kbd>Esc / ⌘[</kbd>
              </div>
              <div className="mac-shortcut-item">
                <span>打开设置</span>
                <kbd>⌘,</kbd>
              </div>
            </div>
          </section>

          <footer className="mac-about-footer">
            <span>微博简 WeiboLite v0.1.0 · 凭据仅存本机 · 喵桃倾心侍奉</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
