/**
 * The one comment input every comment surface shares: the composer under a box on the canvas, the page comment bar at
 * the top of the Comments tab, and a thread's reply bar. A text box that grows with what is typed (up to six lines)
 * and a send button. Enter or the button sends, Shift+Enter starts a new line, Esc cancels where `onCancel` is given.
 * It locks while `onSend` runs, so a comment is sent once however often Enter is pressed, and empties when it succeeds.
 */
import { ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

const MAX_LINES = 6;

interface Props {
  placeholder: string;
  label: string;
  onSend: (text: string) => Promise<unknown>;
  onCancel?: () => void;
  autoFocus?: boolean;
  className?: string;
}

export function CommentInput({ placeholder, label, onSend, onCancel, autoFocus, className }: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const area = box.current;
    if (!area) return;
    area.style.height = "auto";
    const line = parseFloat(getComputedStyle(area).lineHeight) || 20;
    area.style.height = `${Math.min(area.scrollHeight, line * MAX_LINES)}px`;
  }, [text]);
  const send = async () => {
    if (lock.current || !text.trim()) return;
    lock.current = true;
    setSending(true);
    try {
      await onSend(text.trim());
      setText("");
    } finally {
      lock.current = false;
      setSending(false);
      box.current?.focus();
    }
  };
  return (
    <div className={className ? `comment-input ${className}` : "comment-input"} onPointerDown={(e) => e.stopPropagation()}>
      <textarea
        ref={box}
        rows={1}
        autoFocus={autoFocus}
        value={text}
        disabled={sending}
        placeholder={sending ? "Sending" : placeholder}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
          if (e.key === "Escape" && onCancel) onCancel();
        }}
      />
      <button className="comment-send" aria-label="Send" disabled={sending || !text.trim()} onClick={() => void send()}>
        <ArrowUp size={15} strokeWidth={2} />
      </button>
    </div>
  );
}
