import type { ContextMenuEntry, ContextMenuState } from "../components/ContextMenu";
import { api } from "./api";

const EVENT_NAME = "weibolite:context-menu";

/** 任意卡片/元素触发全局 macOS 右键菜单 */
export function showContextMenu(
  e: React.MouseEvent | MouseEvent,
  items: ContextMenuEntry[]
) {
  if (!items.length) return;
  e.preventDefault();
  e.stopPropagation();
  const detail: ContextMenuState = {
    x: e.clientX,
    y: e.clientY,
    items,
  };
  window.dispatchEvent(new CustomEvent<ContextMenuState>(EVENT_NAME, { detail }));
}

export function subscribeContextMenu(
  handler: (menu: ContextMenuState) => void
): () => void {
  const fn = (ev: Event) => {
    const ce = ev as CustomEvent<ContextMenuState>;
    if (ce.detail) handler(ce.detail);
  };
  window.addEventListener(EVENT_NAME, fn);
  return () => window.removeEventListener(EVENT_NAME, fn);
}

/** 将纯文本复制到剪贴板（兼容 WKWebView） */
export async function copyPlainText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** 将图片写入 macOS 系统剪贴板（走 Rust 原生 NSPasteboard，自动兼容私信加密图与各种图片格式） */
export async function copyImageToClipboard(
  url: string,
  onToast?: (msg: string) => void,
  fallbackUrl?: string | null
): Promise<boolean> {
  if (!url) return false;
  try {
    await api.copyImageToClipboard(url, fallbackUrl);
    onToast?.("已复制图片到剪贴板 📋");
    return true;
  } catch (e) {
    onToast?.(`复制图片失败：${e}`);
    return false;
  }
}

/** 去除微博 HTML 标签得到干净纯文本 */
export function stripHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}
