import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, imgProxy, jikeOriginalPic, jikeThumb } from "../lib/api";
import { copyImageToClipboard, copyPlainText, showContextMenu } from "../lib/contextMenuBus";
import { IconCopy, IconExternal, IconImage } from "./Icons";

export interface LightboxItemAction {
  label: string;
  onClick: () => void;
}

export interface LightboxItem {
  /** 高清大图 URL（会自动走 imgProxy） */
  src: string;
  /** 可选：已加载的缩略图 URL，先秒显再无缝切高清 */
  thumb?: string;
  /** 原始外部 URL（用于复制链接 / 浏览器打开） */
  rawUrl?: string;
  /** 顶部计数旁展示的轻简说明（如「发送者 · 时间」或「作者 · 正文摘要」） */
  caption?: string;
  /** 可选快捷动作按钮（如群聊「定位原消息」；点击时自动关闭灯箱并执行） */
  action?: LightboxItemAction;
  /** 原图加载失败时的次选高清（如即刻退回 1500x2000 中图） */
  fallback?: string;
}

export interface LightboxState {
  items: LightboxItem[];
  index: number;
  /** 是否允许首尾循环翻页（单帖默认 true；群聊与照片流传 false，首尾止步并禁用箭头） */
  loop?: boolean;
  /** 画廊会话 ID：用于区分「打开新画廊」与「同一画廊追加更多图片（如照片流续页）」 */
  sessionId?: string;
  /** 翻到接近末尾时触发（如剩余 <= 3 张），用于照片流无缝加载下一页 */
  onReachEnd?: () => void;
}

/** 兼容直接传值与函数式更新（照片流续页时可在不重置缩放/索引的情况下追加图片） */
export type LightboxSetter = (
  next: LightboxState | null | ((prev: LightboxState | null) => LightboxState | null)
) => void;

/** 统一的变换模型：transform: translate(tx,ty) scale(scale)，transform-origin 固定为 0 0 */
interface Transform {
  scale: number;
  tx: number;
  ty: number;
}

const INITIAL_TRANSFORM: Transform = { scale: 1, tx: 0, ty: 0 };
const MIN_SCALE = 1;
const MAX_SCALE = 4;
/** 拖拽/缩放后图片至少保留 80px 在视口内 */
const MIN_VISIBLE = 80;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 将新浪列表缩略图 URL 升级为原图/大图（覆盖 orj360 / wap360 / bmiddle / middle / thumbnail） */
export function toLargePic(url: string): string {
  if (!url) return "";
  return url.replace(
    /\/(orj360|wap360|thumbnail|bmiddle|middle|square)\//,
    "/large/"
  );
}

/** 快捷构造一组图片画廊数据（微博升级 /large/，即刻升级原图 + 已缓存缩略图 0ms 秒显） */
export function buildGallery(
  urls: string[],
  startIndex = 0,
  upgradeWeiboLarge = true,
  action?: LightboxItemAction
): LightboxState {
  const valid = urls.filter(Boolean);
  const jikeThumbSize = valid.length === 1 ? 720 : 480;
  const items: LightboxItem[] = valid.map((u) => {
    if (upgradeWeiboLarge) {
      const large = toLargePic(u);
      return {
        src: large,
        thumb: large !== u ? u : undefined,
        rawUrl: large,
        action,
      };
    }
    const thumb = jikeThumb(u, jikeThumbSize);
    const original = jikeOriginalPic(u);
    return {
      src: original,
      thumb: thumb !== u ? thumb : undefined,
      rawUrl: original,
      fallback: original !== u ? u : undefined,
      action,
    };
  });
  const safeIndex = Math.max(0, Math.min(startIndex, Math.max(0, items.length - 1)));
  return { items, index: safeIndex, loop: true };
}

/** 轻量级预加载去重集合，避免翻页时反复发起同一张高清图的 Image 预加载 */
const PRELOADED_URLS = new Set<string>();
function preloadImageUrl(url: string) {
  if (!url || PRELOADED_URLS.has(url)) return;
  if (PRELOADED_URLS.size > 240) PRELOADED_URLS.clear();
  PRELOADED_URLS.add(url);
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.src = url;
}

interface Props {
  state: LightboxState | null;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

/**
 * 全局统一 Portal 图片灯箱：
 * - 挂载到 document.body，彻底避免父卡片 transform 劫持 position:fixed 引起的跳动与卡顿
 * - 缩放用 { scale, tx, ty } 一套状态，滚轮/捏合以指针为锚点，支持拖拽平移与双击缩放
 * - 支持多图左右切换、缩略图秒显 + 高清渐进替换、Esc 优先关闭
 */
export default function Lightbox({ state, onClose, onToast }: Props) {
  const [index, setIndex] = useState(state?.index ?? 0);
  const [transform, setTransform] = useState<Transform>(INITIAL_TRANSFORM);
  const [dragging, setDragging] = useState(false);
  const [hdLoaded, setHdLoaded] = useState(false);
  const [hdFailed, setHdFailed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const [copyingImg, setCopyingImg] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const transformRef = useRef<Transform>(INITIAL_TRANSFORM);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    tx: number;
    ty: number;
    base: Box;
    moved: boolean;
  } | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const lastCopyTriggerRef = useRef(0);
  const lastSessionRef = useRef<string | LightboxState | null>(null);
  const lastSwipeAtRef = useRef(0);
  const reachEndLenRef = useRef(-1);

  const items = state?.items ?? [];
  const total = items.length;
  const allowLoop = state?.loop !== false;
  const canGoPrev = total > 1 && (allowLoop || index > 0);
  const canGoNext = total > 1 && (allowLoop || index < total - 1);
  const current = items[index];
  const effectiveHd = current ? fallbackSrc || current.src : "";
  const openUrl = current ? current.rawUrl || current.src : "";
  const showError = hdFailed && (!current?.thumb || thumbFailed);
  const isOpen = Boolean(state);

  const goPrev = useCallback(() => {
    if (total <= 1) return;
    setIndex((i) => {
      if (i > 0) return i - 1;
      return allowLoop ? total - 1 : 0;
    });
  }, [total, allowLoop]);

  const goNext = useCallback(() => {
    if (total <= 1) return;
    setIndex((i) => {
      if (i < total - 1) return i + 1;
      return allowLoop ? 0 : total - 1;
    });
  }, [total, allowLoop]);

  const totalRef = useRef(total);
  totalRef.current = total;
  const goPrevRef = useRef(goPrev);
  goPrevRef.current = goPrev;
  const goNextRef = useRef(goNext);
  goNextRef.current = goNext;
  const onReachEndRef = useRef(state?.onReachEnd);
  onReachEndRef.current = state?.onReachEnd;

  // 所有变换写入都同步 ref，滚轮/拖拽事件里不会读到过期的 state
  const applyTransform = useCallback((next: Transform) => {
    const safe = next.scale <= MIN_SCALE ? INITIAL_TRANSFORM : next;
    transformRef.current = safe;
    setTransform(safe);
  }, []);

  /** 读取图片未缩放时的布局位置（getBoundingClientRect 已包含 transform，需反推） */
  const getBaseBox = useCallback((): Box | null => {
    const img = imgRef.current;
    if (!img || !img.offsetWidth) return null;
    const rect = img.getBoundingClientRect();
    const cur = transformRef.current;
    return {
      left: rect.left - cur.tx,
      top: rect.top - cur.ty,
      width: img.offsetWidth,
      height: img.offsetHeight,
    };
  }, []);

  /** 限制图片不会完全移出视口（每个方向至少留 MIN_VISIBLE px） */
  const clampTransform = useCallback((t: Transform, base: Box | null): Transform => {
    if (t.scale <= MIN_SCALE || !base) return t;
    const stage = stageRef.current;
    if (!stage) return t;
    const sr = stage.getBoundingClientRect();
    const w = base.width * t.scale;
    const h = base.height * t.scale;
    const clamp = (v: number, lo: number, hi: number) => {
      const a = Math.min(lo, hi);
      const b = Math.max(lo, hi);
      return Math.min(Math.max(v, a), b);
    };
    return {
      scale: t.scale,
      tx: clamp(
        t.tx,
        sr.left + MIN_VISIBLE - (base.left + w),
        sr.right - MIN_VISIBLE - base.left
      ),
      ty: clamp(
        t.ty,
        sr.top + MIN_VISIBLE - (base.top + h),
        sr.bottom - MIN_VISIBLE - base.top
      ),
    };
  }, []);

  /** 以指针位置为锚点缩放：tx1 = tx - px·(ratio-1)，保证指针下的像素不动 */
  const zoomAt = useCallback(
    (nextScale: number, clientX?: number, clientY?: number) => {
      const cur = transformRef.current;
      const s1 = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(nextScale.toFixed(3))));
      if (s1 <= MIN_SCALE) {
        applyTransform(INITIAL_TRANSFORM);
        return;
      }
      const base = getBaseBox();
      const img = imgRef.current;
      if (!base || !img) {
        applyTransform({ scale: s1, tx: cur.tx, ty: cur.ty });
        return;
      }
      const rect = img.getBoundingClientRect();
      const cx = clientX ?? rect.left + rect.width / 2;
      const cy = clientY ?? rect.top + rect.height / 2;
      // 指针落在图片外时按最近边缘锚定，避免跳到很远的位置
      const px = Math.min(Math.max(cx - rect.left, 0), rect.width);
      const py = Math.min(Math.max(cy - rect.top, 0), rect.height);
      const ratio = s1 / cur.scale;
      applyTransform(
        clampTransform(
          {
            scale: s1,
            // transform: translate(tx,ty) scale(s) 且 origin 为 0 0 时，
            // 指针锚点不动需满足 tx1 = tx - px·(ratio-1)（px/py 为指针相对图片左上角的偏移）
            tx: cur.tx - px * (ratio - 1),
            ty: cur.ty - py * (ratio - 1),
          },
          base
        )
      );
    },
    [applyTransform, clampTransform, getBaseBox]
  );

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

  // 区分「打开新画廊」与「同一 sessionId 追加更多图片（如照片流续页）」：
  // 同一 sessionId 仅允许 items 增长，不重置当前 index 与缩放状态
  useEffect(() => {
    if (!state) {
      lastSessionRef.current = null;
      reachEndLenRef.current = -1;
      return;
    }
    const sessionKey: string | LightboxState = state.sessionId ?? state;
    if (lastSessionRef.current !== sessionKey) {
      lastSessionRef.current = sessionKey;
      reachEndLenRef.current = -1;
      setIndex(Math.max(0, Math.min(state.index, Math.max(0, state.items.length - 1))));
      applyTransform(INITIAL_TRANSFORM);
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    } else if (state.items.length > 0) {
      setIndex((i) => Math.min(i, state.items.length - 1));
    }
  }, [state, applyTransform]);

  // 切图时复位加载与缩放状态
  useEffect(() => {
    if (!current) return;
    applyTransform(INITIAL_TRANSFORM);
    setHdLoaded(!current.thumb || current.thumb === current.src);
    setHdFailed(false);
    setThumbFailed(false);
    setFallbackSrc(null);
  }, [index, current?.src, current?.thumb, applyTransform]);

  // 接近画廊末尾时触发续页加载（同一长度防重）
  useEffect(() => {
    if (!state || !onReachEndRef.current || total <= 0) return;
    if (index >= total - 3 && reachEndLenRef.current !== total) {
      reachEndLenRef.current = total;
      onReachEndRef.current();
    }
  }, [state, index, total]);

  // 静默预加载后 2 张与前 1 张，连续翻群聊/照片流几乎零等待
  useEffect(() => {
    if (!state || total <= 1) return;
    const step = (offset: number) => {
      const target = index + offset;
      if (target >= 0 && target < total) return target;
      if (!allowLoop) return -1;
      return ((target % total) + total) % total;
    };
    const neighbors = [step(1), step(2), step(-1)].filter(
      (i, pos, arr) => i >= 0 && i < total && i !== index && arr.indexOf(i) === pos
    );
    neighbors.forEach((i) => {
      preloadImageUrl(imgProxy(items[i].src));
    });
  }, [state, index, total, items, allowLoop]);

  // 滚轮 / 触控板捏合缩放 + 未放大时触控板横向滑切图：必须 passive:false 才能阻止页面滚动
  useEffect(() => {
    if (!isOpen) return;
    const stage = stageRef.current;
    if (!stage) return;
    const stageHeight = stage.clientHeight;
    function onWheel(e: WheelEvent) {
      const cur = transformRef.current;
      // 未放大且非捏合且横向意图明显：触控板左右滑动切图（带 340ms 冷却防连跳）
      if (
        cur.scale <= MIN_SCALE &&
        !e.ctrlKey &&
        Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.4
      ) {
        e.preventDefault();
        if (Math.abs(e.deltaX) > 22 && totalRef.current > 1) {
          const now = Date.now();
          if (now - lastSwipeAtRef.current >= 340) {
            lastSwipeAtRef.current = now;
            if (e.deltaX > 0) goNextRef.current();
            else goPrevRef.current();
          }
        }
        return;
      }

      e.preventDefault();
      const delta =
        e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stageHeight : 1);
      const factor = e.ctrlKey ? 0.012 : 0.003;
      const next = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, cur.scale * Math.exp(-delta * factor))
      );
      if (Math.abs(next - cur.scale) < 0.001) return;
      zoomAt(next, e.clientX, e.clientY);
    }
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [isOpen, zoomAt]);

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
        goPrev();
      } else if (e.key === "ArrowRight" && total > 1) {
        e.preventDefault();
        goNext();
      } else if (e.key === "Home" && total > 1) {
        e.preventDefault();
        setIndex(0);
      } else if (e.key === "End" && total > 1) {
        e.preventDefault();
        setIndex(total - 1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomAt(transformRef.current.scale + 0.25);
      } else if (e.key === "-") {
        e.preventDefault();
        zoomAt(transformRef.current.scale - 0.25);
      } else if (e.key === "0") {
        e.preventDefault();
        applyTransform(INITIAL_TRANSFORM);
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
  }, [state, total, onClose, handleCopyImage, zoomAt, applyTransform, goPrev, goNext]);

  // 卸载时清掉延时的单击关闭定时器（双击空白处时用它区分单次点击）
  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    },
    []
  );

  if (!state || !current) return null;

  const displaySrc = hdFailed && current.thumb ? imgProxy(current.thumb) : imgProxy(effectiveHd);
  const thumbSrc = current.thumb ? imgProxy(current.thumb) : null;
  const thumbPlaceholderVisible = Boolean(thumbSrc && !hdLoaded && !hdFailed);
  const zoomed = transform.scale > 1;

  // transform-origin 为 0 0，直接套用统一变换；未放大时不留额外合成层
  const imgStyle: React.CSSProperties = zoomed
    ? {
        transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.scale})`,
        transformOrigin: "0 0",
      }
    : {};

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

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!zoomed || e.button !== 0) return;
    const base = getBaseBox();
    if (!base) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      tx: transformRef.current.tx,
      ty: transformRef.current.ty,
      base,
      moved: false,
    };
    setDragging(true);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    applyTransform(
      clampTransform(
        { scale: transformRef.current.scale, tx: drag.tx + dx, ty: drag.ty + dy },
        drag.base
      )
    );
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    setDragging(false);
  }

  function handleDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    e.stopPropagation();
    zoomAt(transformRef.current.scale > 1 ? 1 : 2, e.clientX, e.clientY);
  }

  function handleStageClick(e: React.MouseEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget || e.detail > 1) return;
    // 延后关闭，双击空白处时由 onDoubleClick 取消
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 220);
  }

  function handleStageDoubleClick() {
    // 双击空白处不关闭灯箱
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function handleImageError() {
    if (hdFailed) {
      // 高清与缩略图都失败，彻底没图可看
      setThumbFailed(true);
      setHdLoaded(true);
      return;
    }
    if (!fallbackSrc && current?.fallback && current.fallback !== effectiveHd) {
      // 优先退回条目自带的次选高清（如即刻原图失败 → 1500x2000 中图）
      setFallbackSrc(current.fallback);
      return;
    }
    if (!fallbackSrc && effectiveHd.includes("/large/")) {
      // 大图被图床拒了，退回中图再试一次
      setFallbackSrc(effectiveHd.replace("/large/", "/bmiddle/"));
      return;
    }
    setHdFailed(true);
    setHdLoaded(true);
  }

  return createPortal(
    <div
      className="lightbox-portal"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* 顶部信息栏 */}
      <div className="lightbox-topbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-top-left">
          <div className="lightbox-counter">
            {total > 1 ? `${index + 1} / ${total}` : "图片预览"}
            {!hdLoaded && !hdFailed && (
              <span className="lightbox-loading-pill">加载高清原图中…</span>
            )}
            {hdFailed && current.thumb && !thumbFailed && (
              <span className="lightbox-loading-pill">高清加载失败，显示缩略图</span>
            )}
          </div>
          {current.caption && (
            <div className="lightbox-caption" title={current.caption}>
              {current.caption}
            </div>
          )}
        </div>
        <div className="lightbox-top-right">
          {current.action && (
            <button
              type="button"
              className="lightbox-action-btn"
              onClick={() => {
                const fn = current.action?.onClick;
                onClose();
                fn?.();
              }}
            >
              {current.action.label}
            </button>
          )}
          <button
            type="button"
            className="lightbox-close-btn"
            onClick={onClose}
            title="关闭 (Esc)"
          >
            ✕
          </button>
        </div>
      </div>

      {/* 左右切图按钮 */}
      {total > 1 && (
        <>
          <button
            type="button"
            className="lightbox-nav prev"
            disabled={!canGoPrev}
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            title={canGoPrev ? "上一张 (←)" : "已是第一张"}
          >
            ‹
          </button>
          <button
            type="button"
            className="lightbox-nav next"
            disabled={!canGoNext}
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            title={canGoNext ? "下一张 (→)" : "已是最后一张"}
          >
            ›
          </button>
        </>
      )}

      {/* 中间画布：滚轮/捏合缩放、拖拽平移、双击缩放 */}
      <div
        ref={stageRef}
        className={`lightbox-stage ${zoomed ? "zoomed" : ""}`}
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
      >
        <div
          className={`lightbox-img-wrap ${zoomed ? "is-zoomed" : ""} ${
            dragging ? "is-dragging" : ""
          }`}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={handleDoubleClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={handleImageContextMenu}
          title={
            zoomed
              ? "拖拽平移 · 双击 / 滚轮缩放 · 0 复位（右键或 ⌘C 复制图片）"
              : "双击 / 滚轮放大查看细节（右键或 ⌘C 复制图片）"
          }
        >
          {/* 缩略图占位：大图未加载完前先瞬间展示已缓存缩略图 */}
          {thumbPlaceholderVisible && !showError && (
            <img
              ref={imgRef}
              src={thumbSrc!}
              alt=""
              referrerPolicy="no-referrer"
              className="lightbox-img thumb-placeholder"
              style={imgStyle}
            />
          )}
          {showError ? (
            <div className="lightbox-img-error">图片加载失败</div>
          ) : (
            <img
              key={displaySrc}
              ref={thumbPlaceholderVisible ? undefined : imgRef}
              src={displaySrc}
              alt="大图预览"
              referrerPolicy="no-referrer"
              className={`lightbox-img ${zoomed ? "is-zoomed" : ""} ${
                thumbPlaceholderVisible ? "is-loading-hd" : ""
              }`}
              style={imgStyle}
              onLoad={() => setHdLoaded(true)}
              onError={handleImageError}
            />
          )}
        </div>
      </div>

      {/* 底部极简工具栏 */}
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={() => zoomAt(transform.scale - 0.35)}
          disabled={!zoomed}
          title="缩小 (-)"
        >
          －
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={() => (zoomed ? applyTransform(INITIAL_TRANSFORM) : zoomAt(2))}
          title="切换适应 / 2 倍放大 (0 复位)"
        >
          {zoomed ? `${Math.round(transform.scale * 100)}%` : "放大查看"}
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={() => zoomAt(transform.scale + 0.35)}
          disabled={transform.scale >= MAX_SCALE}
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
