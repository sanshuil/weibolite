import type { ReactNode } from "react";
import { IconSidebar } from "./Icons";

interface Props {
  title: string;
  subtitle?: string;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  center?: ReactNode;
  right?: ReactNode;
  onTitleClick?: () => void;
}

/** 统一 52px macOS 毛玻璃顶部工具栏（与红绿灯齐平 · 空白区可拖拽窗口） */
export default function ViewToolbar({
  title,
  subtitle,
  sidebarCollapsed,
  onToggleSidebar,
  center,
  right,
  onTitleClick,
}: Props) {
  return (
    <header
      className={`mac-toolbar ${sidebarCollapsed ? "with-traffic-lights" : ""}`}
      data-tauri-drag-region
    >
      <div className="mac-toolbar-left" data-tauri-drag-region>
        {sidebarCollapsed && onToggleSidebar && (
          <button
            type="button"
            className="toolbar-icon-btn"
            onClick={onToggleSidebar}
            title="显示侧边栏 (⌥⌘S)"
          >
            <IconSidebar size={16} />
          </button>
        )}
        <div
          className={`mac-toolbar-title-group ${onTitleClick ? "clickable" : ""}`}
          onClick={onTitleClick}
          title={onTitleClick ? "点击返回顶部" : undefined}
        >
          <h1 className="mac-toolbar-title">{title}</h1>
          {subtitle && <span className="mac-toolbar-sub">{subtitle}</span>}
        </div>
      </div>

      {center && <div className="mac-toolbar-center">{center}</div>}

      <div className="mac-toolbar-right" data-tauri-drag-region>
        {right}
      </div>
    </header>
  );
}
