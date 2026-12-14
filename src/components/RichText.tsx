import { useMemo } from "react";
import type { ReactNode } from "react";
import WeiboEmoji from "./WeiboEmoji";

/** 微博正文富文本：#话题# / @提及 / URL / <br> 换行都可识别。
 *  不再使用 innerHTML 注入原始 HTML（顺带消灭 XSS 面），
 *  而是解析成纯文本段 + 链接段再分别渲染。 */

interface Props {
  /** 后端传来的原始文本（可能含 m.weibo.cn 风格的 <a>/<br> 标签） */
  html: string;
  /** 点击 @提及 或用户链接（参数是昵称） */
  onUser: (name: string) => void;
  /** 点击 #话题#（参数是不带 # 的话题词） */
  onTopic: (topic: string) => void;
  /** 点击外部链接（绝对 http/https URL） */
  onUrl: (url: string) => void;
  /** 点击正文内残留的「全文 / 展开」锚点时优先原地展开全文 */
  onExpandFull?: () => void;
}

type Part =
  | { t: "text"; s: string }
  | { t: "a"; href: string; s: string };

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, "");
}

/** 把原始 HTML 解析成段序列：<a href> 段保留 href，其余剥标签为纯文本，<br> 变 \n */
function parseHtml(html: string): Part[] {
  const parts: Part[] = [];
  const re =
    /<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>|<br\s*\/?>|<[^>]+>/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  const pushText = (raw: string) => {
    const s = decodeEntities(stripTags(raw));
    if (s) parts.push({ t: "text", s });
  };
  while ((m = re.exec(html))) {
    if (m.index > last) pushText(html.slice(last, m.index));
    if (m[1] !== undefined) {
      parts.push({
        t: "a",
        href: decodeEntities(m[1]),
        s: decodeEntities(stripTags(m[2])),
      });
    } else if (/^<br/i.test(m[0])) {
      parts.push({ t: "text", s: "\n" });
    } // 其余标签直接丢弃
    last = m.index + m[0].length;
  }
  if (last < html.length) pushText(html.slice(last));
  return parts;
}

/** 纯文本里的 @提及 / #话题# / URL 链接化（每次调用新建正则，避免 lastIndex 串扰） */
function linkifyText(
  text: string,
  keyPrefix: string,
  h: Pick<Props, "onUser" | "onTopic" | "onUrl">
): ReactNode[] {
  const out: ReactNode[] = [];
  const re =
    /(https?:\/\/[^\s<>"'）】，。；！？]+)|#([^#\n]{1,50}?)#|@([0-9A-Za-z_\u4e00-\u9fa5\-·]{1,30})/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) {
      out.push(
        <span key={`${keyPrefix}t${out.length}`}><WeiboEmoji text={text.slice(last, m.index)} /></span>
      );
    }
    const [full, url, topic, mention] = m;
    const click = (fn: () => void) => (e: React.MouseEvent) => {
      e.stopPropagation();
      fn();
    };
    if (url) {
      out.push(
        <span
          key={`${keyPrefix}u${out.length}`}
          className="rt-link"
          onClick={click(() => h.onUrl(url))}
        >
          {url}
        </span>
      );
    } else if (topic !== undefined) {
      out.push(
        <span
          key={`${keyPrefix}h${out.length}`}
          className="rt-link rt-topic"
          onClick={click(() => h.onTopic(topic.trim()))}
        >
          #{topic}#
        </span>
      );
    } else if (mention) {
      out.push(
        <span
          key={`${keyPrefix}m${out.length}`}
          className="rt-link rt-user"
          onClick={click(() => h.onUser(mention))}
        >
          @{mention}
        </span>
      );
    }
    last = m.index + full.length;
  }
  if (last < text.length) {
    out.push(<span key={`${keyPrefix}t${out.length}`}><WeiboEmoji text={text.slice(last)} /></span>);
  }
  return out;
}

export default function RichText({ html, onUser, onTopic, onUrl, onExpandFull }: Props) {
  const parts = useMemo(() => parseHtml(html ?? ""), [html]);
  const h = { onUser, onTopic, onUrl };

  return (
    <>
      {parts.map((p, i) => {
        if (p.t === "text") {
          return <span key={`s${i}`}>{linkifyText(p.s, `s${i}-`, h)}</span>;
        }
        // 原始 <a> 段：按 href 判断是全文锚点 / 用户 / 话题 / 外链
        const href = p.href;
        const label = p.s;
        const cleanLabel = label.replace(/[\s….·\u200b\ufeff]/g, "");
        if (onExpandFull && (cleanLabel === "全文" || cleanLabel === "展开")) {
          return (
            <span
              key={`a${i}`}
              className="rt-link"
              onClick={(e) => {
                e.stopPropagation();
                onExpandFull();
              }}
            >
              {label}
            </span>
          );
        }
        if (href.includes("/n/") || href.includes("weibo.com/u/") || href.includes("/u/")) {
          // 用户链接：文本一般就是 "@昵称"
          const name = label.replace(/^@/, "").trim();
          return (
            <span
              key={`a${i}`}
              className="rt-link rt-user"
              onClick={(e) => {
                e.stopPropagation();
                if (name) onUser(name);
              }}
            >
              {label}
            </span>
          );
        }
        if (href.includes("q=") || href.includes("search")) {
          const topic = label.replace(/#/g, "").trim();
          return (
            <span
              key={`a${i}`}
              className="rt-link rt-topic"
              onClick={(e) => {
                e.stopPropagation();
                if (topic) onTopic(topic);
              }}
            >
              {label}
            </span>
          );
        }
        const abs = /^https?:\/\//i.test(href)
          ? href
          : `https://m.weibo.cn${href.startsWith("/") ? "" : "/"}${href}`;
        return (
          <span
            key={`a${i}`}
            className="rt-link"
            onClick={(e) => {
              e.stopPropagation();
              onUrl(abs);
            }}
          >
            {label}
          </span>
        );
      })}
    </>
  );
}
