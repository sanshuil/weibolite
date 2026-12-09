import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, imgProxy } from "../lib/api";
import { copyImageToClipboard, copyPlainText, showContextMenu } from "../lib/contextMenuBus";
import { IconCopy, IconExternal, IconImage } from "./Icons";

export interface LightboxItem {
  /** 高清大图 URL（会自动走 imgProxy） */
  src: string;
  /** 可选：已加载的缩略图 URL，先秒显再无缝切高清 */
  thumb?: string;
  /** 原始外部 URL（用于复制链接 / 浏览器打开） */
  rawUrl?: string;
}

export interface LightboxState {
  items: LightboxItem[];
  index: number;
}

/** 将新浪列表缩略图 URL 升级为原图/大图 */
export function toLargePic(url: string): string {
  if (!url) return "";
  return url
    .replace(/\/orj360\//, "/large/")
    .replace(/\/bmiddle\//, "/large/")
    .replace(/\/thumbnail\//, "/large/")
    .replace(/\/middle\//, "/large/");
}

/** 快捷构造一组微博图片画廊数据 */
export function buildGallery(
  urls: string[],
  startIndex = 0,
  upgradeWeiboLarge = true
): LightboxState {
  const items: LightboxItem[] = urls
    .filter(Boolean)
    .map((u) => {
      const large = upgradeWeiboLarge ? toLargePic(u) : u;
      return {
        src: large,
        thumb: large !== u ? u : undefined,
        rawUrl: large,
      };
    });
  const safeIndex = Math.max(0, Math.min(startIndex, Math.max(0, items.length - 1)));
  return { items, index: safeIndex };
}

interface Props {
  state: LightboxState | null;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

/**
 * 全局统一 Portal 图片灯箱：
 * - 挂载到 document.body，彻底避免父卡片 transform 劫持 position:fixed 引起的跳动与卡顿
 * - 去掉高开销全屏 blur(18px)，切换与开关丝滑不掉帧
 * - 支持多图左右切换、缩略图秒显 + 高清渐进替换、长图缩放滚动、Esc 优先关闭
 */
export default function Lightbox({ state, onClose, onToast }: Props) {
  const [index, setIndex] = useState(state?.index ?? 0);
  const [zoomed, setZoomed] = useState(false);
  const [scale, setScale] = useState(1);
  const [hdLoaded, setHdLoaded] = useState(false);
  const [hdFailed, setHdFailed] = useState(false);
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const [copyingImg, setCopyingImg] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const lastCopyTriggerRef = useRef(0);

  const items = state?.items ?? [];
  const total = items.length;
  const current = items[index];
  const effectiveHd = current ? fallbackSrc || current.src : "";
  const openUrl = current ? current.rawUrl || current.src : "";

  const handleCopyImage = useCallback(async () => {
    if (!current || copyingImg) return;
    const now = Date.now();
    if (now - lastCopyTriggerRef.current < 350) return;
    lastCopyTriggerRef.current = now;
    const primary = hdFailed && current.thumb ? current.thumb : effectiveHd;
    const fallback = current.thumb && current.thumb !== primary ? current.thumb : null;
    setCopyingImg(true);
    try {
      await copyImageToClipboard(primary, onToast, fallback);
    } finally {
      setCopyingImg(false);
    }
  }, [copyingImg, current, effectiveHd, hdFailed, onToast]);

  const handleCopyLink = useCallback(async () => {
    if (!openUrl) return;
    const ok = await copyPlainText(openUrl);
    onToast?.(ok ? "已复制图片链接 📋" : "复制失败，请尝试浏览器打开");
  }, [openUrl, onToast]);

  const handleOpenExternal = useCallback(() => {
    if (!openUrl) return;
    api.openExternal(openUrl).catch((e) => onToast?.(`打开失败：${e}`));
  }, [openUrl, onToast]);

  // 外部打开新画廊时同步初始索引
  useEffect(() => {
    if (state) {
      setIndex(Math.max(0, Math.min(state.index, Math.max(0, state.items.length - 1))));
      setZoomed(false);
      setScale(1);
    }
  }, [state]);

  // 切图时复位加载与缩放状态
  useEffect(() => {
    if (!current) return;
    setZoomed(false);
    setScale(1);
    setHdLoaded(!current.thumb || current.thumb === current.src);
    setHdFailed(false);
    setFallbackSrc(null);
    if (stageRef.current) {
      stageRef.current.scrollTop = 0;
      stageRef.current.scrollLeft = 0;
    }
  }, [index, current?.src, current?.thumb]);

  // 静默预加载前后各一张，左右切图更跟手
  useEffect(() => {
    if (!state || total <= 1) return;
    const neighbors = [index - 1, index + 1].filter((i) => i >= 0 && i < total);
    neighbors.forEach((i) => {
      const preload = new Image();
      preload.src = imgProxy(items[i].src);
    });
  }, [state, index, total, items]);

  // 捕获阶段监听键盘：Esc 优先只关灯箱；⌘C 直接复制当前图片到剪贴板
  useEffect(() => {
    if (!state) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "c"
      ) {
        if (window.getSelection()?.toString().trim()) return;
        e.preventDefault();
        e.stopPropagation();
        void handleCopyImage();
      } else if (e.key === "ArrowLeft" && total > 1) {
        e.preventDefault();
        setIndex((i) => (i > 0 ? i - 1 : total - 1));
      } else if (e.key === "ArrowRight" && total > 1) {
        e.preventDefault();
        setIndex((i) => (i < total - 1 ? i + 1 : 0));
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setZoomed(true);
        setScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))));
      } else if (e.key === "-") {
        e.preventDefault();
        setScale((s) => {
          const next = Math.max(1, Number((s - 0.25).toFixed(2)));
          if (next <= 1) setZoomed(false);
          return next;
        });
      } else if (e.key === "0") {
        e.preventDefault();
        setZoomed(false);
        setScale(1);
      }
    }
    function onNativeCopy(e: ClipboardEvent) {
      if (window.getSelection()?.toString().trim()) return;
      e.preventDefault();
      void handleCopyImage();
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("copy", onNativeCopy, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("copy", onNativeCopy, true);
    };
  }, [state, total, onClose, handleCopyImage]);

  if (!state || !current) return null;

  const displaySrc = hdFailed && current.thumb ? imgProxy(current.thumb) : imgProxy(effectiveHd);
  const thumbSrc = current.thumb ? imgProxy(current.thumb) : null;

  function toggleZoom() {
    if (zoomed || scale > 1) {
      setZoomed(false);
      setScale(1);
    } else {
      setZoomed(true);
      setScale(1.65);
    }
  }

  function handleImageContextMenu(e: React.MouseEvent) {
    showContextMenu(e, [
      {
        label: copyingImg ? "正在复制图片…" : "复制图片",
        icon: <IconImage size={13} />,
        shortcut: "⌘C",
        disabled: copyingImg,
        onSelect: () => {
          void handleCopyImage();
        },
      },
      {
        label: "复制图片链接",
        icon: <IconCopy size={13} />,
        disabled: !openUrl,
        onSelect: () => {
          void handleCopyLink();
        },
      },
      { type: "separator" },
      {
        label: "在浏览器中打开原图",
        icon: <IconExternal size={13} />,
        disabled: !openUrl,
        onSelect: handleOpenExternal,
      },
    ]);
  }

  return createPortal(
    <div
      className="lightbox-portal"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      {/* 顶部信息栏 */}
      <div className="lightbox-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-counter">
          {total > 1 ? `${index + 1} / ${total}` : "图片预览"}
          {!hdLoaded && !hdFailed && (
            <span className="lightbox-loading-pill">加载高清原图中…</span>
          )}
        </div>
        <button
          type="button"
          className="lightbox-close-btn"
          onClick={onClose}
          title="关闭 (Esc)"
        >
          ✕
        </button>
      </div>

      {/* 左右切图按钮 */}
      {total > 1 && (
        <>
          <button
            type="button"
            className="lightbox-nav prev"
            onClick={(e) => {
              e.stopPropagation();
              setIndex((i) => (i > 0 ? i - 1 : total - 1));
            }}
            title="上一张 (←)"
          >
            ‹
          </button>
          <button
            type="button"
            className="lightbox-nav next"
            onClick={(e) => {
              e.stopPropagation();
              setIndex((i) => (i < total - 1 ? i + 1 : 0));
            }}
            title="下一张 (→)"
          >
            ›
          </button>
        </>
      )}

      {/* 中间可滚动画布（放大或长图时支持顺滑滚动） */}
      <div
        ref={stageRef}
        className={`lightbox-stage ${zoomed ? "zoomed" : ""}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className="lightbox-img-wrap"
          onClick={(e) => e.stopPropagation()}
        >
          {/* 缩略图占位：大图未加载完前先瞬间展示已缓存缩略图 */}
          {thumbSrc && !hdLoaded && !hdFailed && (
            <img
              src={thumbSrc}
              alt=""
              referrerPolicy="no-referrer"
              className="lightbox-img thumb-placeholder"
            />
          )}
          <img
            key={displaySrc}
            src={displaySrc}
            alt="大图预览"
            referrerPolicy="no-referrer"
            className={`lightbox-img ${zoomed ? "is-zoomed" : ""} ${
              thumbSrc && !hdLoaded && !hdFailed ? "is-loading-hd" : ""
            }`}
            style={
              zoomed && scale !== 1
                ? {
                    maxWidth: "none",
                    maxHeight: "none",
                    width: `${Math.round(scale * 60)}vw`,
                  }
                : undefined
            }
            onLoad={() => setHdLoaded(true)}
            onError={() => {
              if (!fallbackSrc && effectiveHd.includes("/large/")) {
                setFallbackSrc(effectiveHd.replace("/large/", "/bmiddle/"));
              } else {
                setHdFailed(true);
                setHdLoaded(true);
              }
            }}
            onClick={toggleZoom}
            onContextMenu={handleImageContextMenu}
            title={zoomed ? "点击恢复适应屏幕（右键或 ⌘C 复制图片）" : "点击放大查看细节/长图（右键或 ⌘C 复制图片）"}
          />
        </div>
      </div>

      {/* 底部极简工具栏 */}
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={() => {
            setScale((s) => {
              const next = Math.max(1, Number((s - 0.35).toFixed(2)));
              if (next <= 1) setZoomed(false);
              return next;
            });
          }}
          disabled={!zoomed && scale <= 1}
          title="缩小 (-)"
        >
          －
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={toggleZoom}
          title="切换适应 / 放大 (0 复位)"
        >
          {zoomed ? `${Math.round(scale * 100)}%` : "放大查看"}
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={() => {
            setZoomed(true);
            setScale((s) => Math.min(3, Number((s + 0.35).toFixed(2))));
          }}
          title="放大 (+)"
        >
          ＋
        </button>
        <span className="lightbox-tool-sep" />
        <button
          type="button"
          className="lightbox-tool-btn primary-copy"
          onClick={() => void handleCopyImage()}
          disabled={copyingImg}
          title="复制图片到系统剪贴板 (⌘C)"
        >
          {copyingImg ? "复制中…" : "复制图片"}
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={() => void handleCopyLink()}
          title="复制图片链接"
        >
          复制链接
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={handleOpenExternal}
          title="在系统浏览器打开原图"
        >
          原图 ↗
        </button>
      </div>
    </div>,
    document.body
  );
}
