import { invoke } from "@tauri-apps/api/core";
import type { ChatSystemKind } from "./types";

export type ThemeMode = "system" | "light" | "dark";
export type DensityMode = "compact" | "standard" | "spacious";

export interface UiPreferences {
  theme: ThemeMode;
  density: DensityMode;
  sidebarCollapsed: boolean;
  chatListWidth: number;
  /** 屏蔽的群系统消息子类（recall | join | upgrade | early_bird | notice） */
  mutedSystemKinds: ChatSystemKind[];
  /** 本地置顶会话 ID（按置顶顺序排在最前） */
  pinnedChatIds: string[];
  /** 本地静音会话 ID */
  mutedChatIds: string[];
  /** 群聊/私信右侧「群资料」Inspector 面板是否展开 */
  chatInspectorOpen: boolean;
  /** 已关闭的群公告横幅（chatId -> summary 文本） */
  dismissedBanners: Record<string, string>;
}

const KEY = "weibolite.ui.prefs.v1";

const VALID_SYSTEM_KINDS: ChatSystemKind[] = [
  "recall",
  "join",
  "upgrade",
  "early_bird",
  "notice",
];

const DEFAULTS: UiPreferences = {
  theme: "system",
  density: "standard",
  sidebarCollapsed: false,
  chatListWidth: 276,
  mutedSystemKinds: ["join", "upgrade", "early_bird", "notice"],
  pinnedChatIds: [],
  mutedChatIds: [],
  chatInspectorOpen: true,
  dismissedBanners: {},
};

export function loadPreferences(): UiPreferences {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      return {
        ...DEFAULTS,
        mutedSystemKinds: [...DEFAULTS.mutedSystemKinds],
        pinnedChatIds: [],
        mutedChatIds: [],
        dismissedBanners: {},
      };
    }
    const parsed = JSON.parse(raw);
    const muted = Array.isArray(parsed.mutedSystemKinds)
      ? parsed.mutedSystemKinds.filter((k: unknown): k is ChatSystemKind =>
          VALID_SYSTEM_KINDS.includes(k as ChatSystemKind)
        )
      : [...DEFAULTS.mutedSystemKinds];
    const pinnedChatIds = Array.isArray(parsed.pinnedChatIds)
      ? parsed.pinnedChatIds.filter((x: unknown): x is string => typeof x === "string" && x.length > 0)
      : [];
    const mutedChatIds = Array.isArray(parsed.mutedChatIds)
      ? parsed.mutedChatIds.filter((x: unknown): x is string => typeof x === "string" && x.length > 0)
      : [];
    const dismissedBanners: Record<string, string> =
      parsed.dismissedBanners && typeof parsed.dismissedBanners === "object"
        ? Object.fromEntries(
            Object.entries(parsed.dismissedBanners).filter(
              (entry): entry is [string, string] =>
                typeof entry[0] === "string" && typeof entry[1] === "string"
            )
          )
        : {};
    return {
      theme:
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : DEFAULTS.theme,
      density:
        parsed.density === "compact" ||
        parsed.density === "standard" ||
        parsed.density === "spacious"
          ? parsed.density
          : DEFAULTS.density,
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      chatListWidth:
        typeof parsed.chatListWidth === "number" &&
        parsed.chatListWidth >= 210 &&
        parsed.chatListWidth <= 420
          ? parsed.chatListWidth
          : DEFAULTS.chatListWidth,
      mutedSystemKinds: muted,
      pinnedChatIds,
      mutedChatIds,
      chatInspectorOpen:
        typeof parsed.chatInspectorOpen === "boolean"
          ? parsed.chatInspectorOpen
          : DEFAULTS.chatInspectorOpen,
      dismissedBanners,
    };
  } catch {
    return {
      ...DEFAULTS,
      mutedSystemKinds: [...DEFAULTS.mutedSystemKinds],
      pinnedChatIds: [],
      mutedChatIds: [],
      dismissedBanners: {},
    };
  }
}

export function savePreferences(prefs: UiPreferences) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
  applyPreferencesToDom(prefs);
}

export function applyPreferencesToDom(prefs: UiPreferences) {
  const root = document.documentElement;
  if (prefs.theme === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", prefs.theme);
  }
  root.setAttribute("data-density", prefs.density);
  // 同步原生 macOS NSWindow 外观，避免系统深色+应用浅色时毛玻璃侧栏发黑割裂
  invoke("set_window_theme", { theme: prefs.theme }).catch(() => {});
}
