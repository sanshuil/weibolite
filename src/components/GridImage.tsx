import { useEffect, useState } from "react";

/** 图片加载失败时的灰底小图标占位（SVG data URI，避免额外网络请求与破图） */
const FAILED_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Crect width='48' height='48' fill='none'/%3E%3Crect x='7' y='10' width='34' height='28' rx='4' fill='none' stroke='%238e8e93' stroke-width='2.5'/%3E%3Ccircle cx='17' cy='19' r='3.5' fill='%238e8e93'/%3E%3Cpath d='M11 34 L21 24 L27 30 L32 26 L38 34 Z' fill='%238e8e93'/%3E%3C/svg%3E";

interface Props {
  src: string;
  /** 可选兜底原图：缩略图偶发加载失败时先无感退回原图，再失败才显示灰底占位 */
  fallbackSrc?: string;
  className?: string;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

/** 卡片配图统一入口：保留懒加载，失败时先退回兜底图，仍失败降级为占位图而不是留破图 */
export default function GridImage({ src, fallbackSrc, className = "", onClick, onContextMenu }: Props) {
  const [useFallback, setUseFallback] = useState(false);
  const [failed, setFailed] = useState(false);

  // 卡片被复用展示别的图片时，复位降级与失败态
  useEffect(() => {
    setUseFallback(false);
    setFailed(false);
  }, [src, fallbackSrc]);

  const effectiveSrc = failed
    ? FAILED_IMAGE
    : useFallback && fallbackSrc
    ? fallbackSrc
    : src;

  return (
    <img
      src={effectiveSrc}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      className={`${className}${failed ? " pic-failed" : ""}`}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onError={() => {
        if (!useFallback && fallbackSrc && fallbackSrc !== src) {
          setUseFallback(true);
        } else {
          setFailed(true);
        }
      }}
    />
  );
}
