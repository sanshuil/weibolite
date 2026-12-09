import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type ContextMenuEntry =
  | { type: "separator" }
  | {
      type?: "item";
      label: string;
      icon?: React.ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuEntry[];
}

interface Props {
  menu: ContextMenuState | null;
  onClose: () => void;
}

/** macOS 风格毛玻璃上下文菜单（自动边界避让 + 键盘 Esc / 滚动 / 外部点击关闭） */
export default function ContextMenu({ menu, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = el?.offsetWidth ?? 196;
    const h = el?.offsetHeight ?? 180;
    const left = Math.min(Math.max(pad, menu.x), Math.max(pad, vw - w - pad));
    const top = Math.min(Math.max(pad, menu.y), Math.max(pad, vh - h - pad));
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu, onClose]);

  if (!menu || menu.items.length === 0) return null;

  return createPortal(
    <div
      ref={menuRef}
      className="mac-context-menu"
      style={{
        left: pos ? pos.left : menu.x,
        top: pos ? pos.top : menu.y,
        opacity: pos ? 1 : 0,
      }}
      role="menu"
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((item, idx) => {
        if (item.type === "separator") {
          return <div key={`sep-${idx}`} className="mac-ctx-sep" role="separator" />;
        }
        return (
          <button
            key={idx}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={`mac-ctx-item ${item.danger ? "danger" : ""}`}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.icon && <span className="mac-ctx-icon">{item.icon}</span>}
            <span className="mac-ctx-label">{item.label}</span>
            {item.shortcut && <span className="mac-ctx-kbd">{item.shortcut}</span>}
          </button>
        );
      })}
    </div>,
    document.body
  );
}
