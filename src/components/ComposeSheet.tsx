import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { IconClose, IconJike, IconSend, IconTimeline } from "./Icons";

export type ComposeTarget = "weibo" | "jike";

interface Props {
  open: boolean;
  defaultTarget?: ComposeTarget;
  onClose: () => void;
  onToast: (msg: string) => void;
  onPublished?: (target: ComposeTarget) => void;
}

/** macOS 原生 Sheet 风格撰写弹窗（⌘N 打开 · ⌘Enter 发送 · Esc 关闭） */
export default function ComposeSheet({
  open,
  defaultTarget = "weibo",
  onClose,
  onToast,
  onPublished,
}: Props) {
  const [target, setTarget] = useState<ComposeTarget>(defaultTarget);
  const [draft, setDraft] = useState("");
  const [jikeTopic, setJikeTopic] = useState("");
  const [posting, setPosting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setTarget(defaultTarget);
      const t = setTimeout(() => textareaRef.current?.focus(), 40);
      return () => clearTimeout(t);
    }
  }, [open, defaultTarget]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  async function submit() {
    const content = draft.trim();
    if (!content || posting) return;
    setPosting(true);
    try {
      if (target === "weibo") {
        await api.postStatus(content);
        onToast("微博发布成功喵～");
      } else {
        await api.jikeCreatePost(content, jikeTopic.trim() || null);
        onToast("即刻动态发布成功喵～");
      }
      setDraft("");
      setJikeTopic("");
      onPublished?.(target);
      onClose();
    } catch (e) {
      onToast(`发布失败：${e}`);
    } finally {
      setPosting(false);
    }
  }

  return createPortal(
    <div className="mac-sheet-backdrop" onClick={onClose}>
      <div
        className="mac-sheet compose-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="新动态"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mac-sheet-header">
          <button
            type="button"
            className="mac-sheet-close"
            onClick={onClose}
            title="关闭 (Esc)"
          >
            <IconClose size={13} />
          </button>

          <div className="mac-segmented compose-sheet-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={target === "weibo"}
              className={target === "weibo" ? "active" : ""}
              onClick={() => setTarget("weibo")}
            >
              <IconTimeline size={13} />
              <span>微博</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={target === "jike"}
              className={target === "jike" ? "active" : ""}
              onClick={() => setTarget("jike")}
            >
              <IconJike size={13} />
              <span>即刻</span>
            </button>
          </div>

          <button
            type="button"
            className="primary mac-sheet-submit"
            disabled={posting || !draft.trim()}
            onClick={submit}
          >
            <IconSend size={13} />
            <span>{posting ? "发送中…" : "发布"}</span>
          </button>
        </div>

        <div className="compose-sheet-body">
          <textarea
            ref={textareaRef}
            rows={6}
            placeholder={
              target === "weibo"
                ? "写点什么发到微博…"
                : "分享此刻的想法到即刻…"
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
          />

          {target === "jike" && (
            <div className="compose-sheet-topic">
              <input
                type="text"
                placeholder="关联即刻圈子 ID（可选）"
                value={jikeTopic}
                onChange={(e) => setJikeTopic(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="compose-sheet-foot">
          <span className="char-count">{draft.length} 字</span>
          <span className="shortcut-hint">⌘Return 发布 · Esc 取消</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
