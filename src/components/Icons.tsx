import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function base(size = 16, props?: IconProps): SVGProps<SVGSVGElement> {
  const { size: _s, ...rest } = props || {};
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    ...rest,
  };
}

export function IconSidebar(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <rect x="3" y="4.5" width="18" height="15" rx="3" />
      <path d="M9 4.5v15" />
      <path d="M5.7 8.5h1.1M5.7 11.5h1.1" />
    </svg>
  );
}

export function IconTimeline(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="M7.5 9h6.5M7.5 12.5h9M7.5 16h5.5" />
    </svg>
  );
}

export function IconSearch(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M19.5 19.5 16 16" />
    </svg>
  );
}

export function IconChats(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <path d="M8.5 17.5h-.4A4.6 4.6 0 0 1 3.5 13v-2.4A4.6 4.6 0 0 1 8.1 6h7.8a4.6 4.6 0 0 1 4.6 4.6V13a4.6 4.6 0 0 1-4.6 4.5h-3.4L8.5 20z" />
    </svg>
  );
}

export function IconJike(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <path d="M13 2.8 5 13.5h6l-1 7.7 8-10.7h-6z" />
    </svg>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v2.3M12 18.7V21M21 12h-2.3M5.3 12H3M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6M18.4 18.4l-1.6-1.6M7.2 7.2 5.6 5.6" />
    </svg>
  );
}

export function IconCompose(props: IconProps) {
  return (
    <svg {...base(props.size ?? 16, props)}>
      <path d="M12 5H6.5A2.5 2.5 0 0 0 4 7.5v10A2.5 2.5 0 0 0 6.5 20h10a2.5 2.5 0 0 0 2.5-2.5V12" />
      <path d="M18.2 4.3a1.9 1.9 0 0 1 2.7 2.7L12 15.9l-3.4.8.8-3.4z" />
    </svg>
  );
}

export function IconRefresh(props: IconProps) {
  return (
    <svg {...base(props.size ?? 15, props)}>
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 4.5v4.2h-4.2" />
    </svg>
  );
}

export function IconHeart(props: IconProps & { filled?: boolean }) {
  const { filled, ...rest } = props;
  return (
    <svg
      {...base(props.size ?? 14, rest)}
      fill={filled ? "currentColor" : "none"}
    >
      <path d="M12 20.3s-7.5-4.7-8.8-9.3C2.3 7.8 4.4 5 7.4 5c1.8 0 3.3 1 4.6 2.5C13.3 6 14.8 5 16.6 5c3 0 5.1 2.8 4.2 6-1.3 4.6-8.8 9.3-8.8 9.3z" />
    </svg>
  );
}

export function IconComment(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M20 11.5c0 4.1-3.6 7.5-8 7.5-1.2 0-2.3-.2-3.4-.7L4 19.5l1.3-3.6A7.1 7.1 0 0 1 4 11.5C4 7.4 7.6 4 12 4s8 3.4 8 7.5z" />
    </svg>
  );
}

export function IconRepost(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M17 4l3 3-3 3" />
      <path d="M4 11V9a2 2 0 0 1 2-2h14" />
      <path d="M7 20l-3-3 3-3" />
      <path d="M20 13v2a2 2 0 0 1-2 2H4" />
    </svg>
  );
}

export function IconExternal(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M14 5h5v5" />
      <path d="M10 14 19 5" />
      <path d="M19 14v3.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 17.5v-11A1.5 1.5 0 0 1 6.5 5H10" />
    </svg>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M12 3v11" />
      <path d="m7.5 9.5 4.5 4.5 4.5-4.5" />
      <path d="M5 17v2h14v-2" />
    </svg>
  );
}

export function IconCopy(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
    </svg>
  );
}

export function IconUser(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <circle cx="12" cy="8.2" r="3.6" />
      <path d="M5 19.5c.8-3.4 3.5-5.3 7-5.3s6.2 1.9 7 5.3" />
    </svg>
  );
}

export function IconTag(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M10.5 4H5.2A1.2 1.2 0 0 0 4 5.2v5.3a1.5 1.5 0 0 0 .44 1.06l7.5 7.5a1.5 1.5 0 0 0 2.12 0l5-5a1.5 1.5 0 0 0 0-2.12l-7.5-7.5A1.5 1.5 0 0 0 10.5 4z" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconFlame(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M12.5 3.5c.6 2.8-1 4.6-2.3 5.9-1.2 1.2-2.2 2.4-2.2 4.3a4 4 0 0 0 8 0c0-2.3-1.4-3.7-2-4.6-.2 1.1-.9 1.9-1.7 2.2.7-2.2 1.5-5.1.2-7.8z" />
    </svg>
  );
}

export function IconSparkles(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M12 3.5 13.7 9l5.3 1.7-5.3 1.7L12 18l-1.7-5.6L5 10.7 10.3 9z" />
      <path d="M18.5 4v3M17 5.5h3" />
    </svg>
  );
}

export function IconBell(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M18 15.5H6l1.4-2.2V10a4.6 4.6 0 0 1 9.2 0v3.3z" />
      <path d="M10 18.5a2.1 2.1 0 0 0 4 0" />
    </svg>
  );
}

export function IconSend(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M20.5 4.5 10 15" />
      <path d="M20.5 4.5 14 20.5l-4-6-6-4z" />
    </svg>
  );
}

export function IconChevronLeft(props: IconProps) {
  return (
    <svg {...base(props.size ?? 15, props)}>
      <path d="M14.5 6 8.5 12l6 6" />
    </svg>
  );
}

export function IconClose(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />
    </svg>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M5 12.5 9.5 17 19 7.5" />
    </svg>
  );
}

export function IconImage(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <circle cx="9" cy="9.5" r="1.4" />
      <path d="m20.5 15.5-4.8-4.5-6.2 6" />
    </svg>
  );
}

export function IconKey(props: IconProps) {
  return (
    <svg {...base(props.size ?? 15, props)}>
      <circle cx="8.5" cy="12" r="3.8" />
      <path d="M12.3 12H20.5M17.5 12v3M20 12v2.4" />
    </svg>
  );
}

export function IconServer(props: IconProps) {
  return (
    <svg {...base(props.size ?? 15, props)}>
      <rect x="3.5" y="4.5" width="17" height="6" rx="2" />
      <rect x="3.5" y="13.5" width="17" height="6" rx="2" />
      <circle cx="7" cy="7.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="7" cy="16.5" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconSun(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <circle cx="12" cy="12" r="3.8" />
      <path d="M12 3.2v2M12 18.8v2M20.8 12h-2M5.2 12h-2M18.2 5.8l-1.4 1.4M7.2 16.8l-1.4 1.4M18.2 18.2l-1.4-1.4M7.2 7.2 5.8 5.8" />
    </svg>
  );
}

export function IconMoon(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M19.5 14.2A7.5 7.5 0 0 1 9.8 4.5a7.5 7.5 0 1 0 9.7 9.7z" />
    </svg>
  );
}

export function IconMonitor(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <rect x="3.5" y="4.5" width="17" height="11.5" rx="2" />
      <path d="M8.5 19.5h7M12 16v3.5" />
    </svg>
  );
}

export function IconArrowDown(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M12 5v14M6.5 13.5 12 19l5.5-5.5" />
    </svg>
  );
}

export function IconCrown(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M3.5 17.5 5 8.5l4.2 3.5L12 6.5l2.8 5.5L19 8.5l1.5 9z" />
      <path d="M4.5 20h15" />
    </svg>
  );
}

export function IconFilter(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M4 6h16l-6 7v5l-4 1.5V13z" />
    </svg>
  );
}

export function IconUndo(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M9 7 4 12l5 5" />
      <path d="M4.5 12H15a5 5 0 0 1 0 10h-2" />
    </svg>
  );
}

export function IconShield(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M12 3.5 5 6.2v5.4c0 4.5 3 7.6 7 8.9 4-1.3 7-4.4 7-8.9V6.2z" />
      <path d="m9.2 12.2 2 2 3.8-4" />
    </svg>
  );
}

export function IconStar(props: IconProps & { filled?: boolean }) {
  const { filled, ...rest } = props;
  return (
    <svg
      {...base(props.size ?? 13, rest)}
      fill={filled ? "currentColor" : "none"}
    >
      <path d="m12 3.6 2.5 5.1 5.6.8-4.1 4 1 5.6L12 16.5l-5 2.6 1-5.6-4.1-4 5.6-.8z" />
    </svg>
  );
}

export function IconHistory(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M4.2 12a7.8 7.8 0 1 0 2.3-5.5" />
      <path d="M4 4.5v3.8h3.8" />
      <path d="M12 8v4.2l2.8 1.6" />
    </svg>
  );
}

export function IconPin(props: IconProps & { filled?: boolean }) {
  const { filled, ...rest } = props;
  return (
    <svg {...base(props.size ?? 13, rest)} fill={filled ? "currentColor" : "none"}>
      <path d="M14.5 4.5 19.5 9.5 17 12l-1.5-.5-3.2 3.2.8 2.8-1.4 1.4-3.3-3.3-3.9 3.9-.6-.6 3.9-3.9-3.3-3.3 1.4-1.4 2.8.8 3.2-3.2-.5-1.5z" />
    </svg>
  );
}

export function IconBellOff(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M9.2 5.3A4.6 4.6 0 0 1 16.6 9v3.2" />
      <path d="M18 15.5H6l1.4-2.2V10c0-.7.1-1.3.4-1.9" />
      <path d="M10 18.5a2.1 2.1 0 0 0 4 0" />
      <path d="M4 4l16 16" />
    </svg>
  );
}

export function IconUsers(props: IconProps) {
  return (
    <svg {...base(props.size ?? 15, props)}>
      <circle cx="9.2" cy="8.5" r="3.2" />
      <path d="M3.5 19c.7-3 3-4.6 5.7-4.6s5 1.6 5.7 4.6" />
      <path d="M15.8 5.8a2.7 2.7 0 0 1 0 5.4" />
      <path d="M17.2 14.8c1.9.4 3.3 1.8 3.8 4.2" />
    </svg>
  );
}

export function IconMoreHorizontal(props: IconProps) {
  return (
    <svg {...base(props.size ?? 15, props)}>
      <circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconLink(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M10 14a4 4 0 0 0 5.6 0l2.8-2.8a4 4 0 0 0-5.6-5.6l-1.5 1.5" />
      <path d="M14 10a4 4 0 0 0-5.6 0L5.6 12.8a4 4 0 1 0 5.6 5.6l1.5-1.5" />
    </svg>
  );
}

export function IconGrid(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </svg>
  );
}

export function IconList(props: IconProps) {
  return (
    <svg {...base(props.size ?? 14, props)}>
      <path d="M8.5 6.5h11.5M8.5 12h11.5M8.5 17.5h11.5" />
      <circle cx="4.5" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="17.5" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <svg {...base(props.size ?? 13, props)}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
