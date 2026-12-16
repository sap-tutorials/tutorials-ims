import {
  useEffect,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';

export type EditableTag = 'h1' | 'h2' | 'h3' | 'p' | 'span' | 'strong';

export interface PlainTextEditableProps {
  value: string;
  onCommit?: (nextValue: string) => void;
  as?: EditableTag;
  className?: string;
  id?: string;
  multiline?: boolean;
  maxLength?: number;
  ariaLabel: string;
  testId?: string;
  dataRole?: string;
  interactive?: boolean;
}

function stripHtmlToPlainText(html: string): string {
  try {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(html, 'text/html');
    return parsed.body?.textContent ?? '';
  } catch {
    return html.replace(/<[^>]*>/g, '');
  }
}

function normalizeText(raw: string, multiline: boolean, maxLength?: number): string {
  let out = raw.replace(/\r\n?/g, '\n');
  if (!multiline) {
    out = out.replace(/\n+/g, ' ');
  }
  if (typeof maxLength === 'number' && maxLength > 0 && out.length > maxLength) {
    out = out.slice(0, maxLength);
  }
  return out;
}

export default function PlainTextEditable({
  value,
  onCommit,
  as = 'span',
  className,
  id,
  multiline = false,
  maxLength,
  ariaLabel,
  testId,
  dataRole,
  interactive = true,
}: PlainTextEditableProps) {
  const elRef = useRef<HTMLElement | null>(null);
  const isFocusedRef = useRef(false);
  const revertedRef = useRef(false);
  const committedOnEnterRef = useRef(false);

  // Keep DOM text synchronized with store value (handles Undo/Redo & Inspector edits)
  useEffect(() => {
    const el = elRef.current;
    if (!interactive || !el || isFocusedRef.current) return;
    if (el.textContent !== value) {
      el.textContent = value;
    }
  }, [value, interactive]);

  const Tag = as;

  if (!interactive) {
    return (
      <Tag id={id} className={className} data-role={dataRole}>
        {value}
      </Tag>
    );
  }

  const commitCurrentText = () => {
    const el = elRef.current;
    if (!el || !onCommit) return;
    const raw = el.textContent ?? '';
    const next = normalizeText(raw, multiline, maxLength);
    if (el.textContent !== next) {
      el.textContent = next;
    }
    if (next !== value) {
      onCommit(next);
    }
  };

  const handleFocus = () => {
    isFocusedRef.current = true;
    revertedRef.current = false;
    committedOnEnterRef.current = false;
  };

  const handleBlur = () => {
    isFocusedRef.current = false;
    if (revertedRef.current) {
      revertedRef.current = false;
      return;
    }
    if (committedOnEnterRef.current) {
      committedOnEnterRef.current = false;
      return;
    }
    commitCurrentText();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      revertedRef.current = true;
      if (elRef.current) {
        elRef.current.textContent = value;
        elRef.current.blur();
      }
      return;
    }

    if (e.key === 'Enter' && !multiline) {
      e.preventDefault();
      e.stopPropagation();
      committedOnEnterRef.current = true;
      commitCurrentText();
      elRef.current?.blur();
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLElement>) => {
    e.preventDefault();
    const clipboard = e.clipboardData;
    const htmlData = clipboard?.getData('text/html') ?? '';
    const plainData = clipboard?.getData('text/plain') ?? '';

    // Always insert plain text only: prefer text/plain directly (already unformatted);
    // fall back to safely extracting textContent from text/html if only HTML was provided.
    const rawInsert = plainData || (htmlData ? stripHtmlToPlainText(htmlData) : '');
    const sanitized = normalizeText(rawInsert, multiline, maxLength);
    const el = elRef.current;
    if (!el) return;

    const ownerDoc = el.ownerDocument;
    const win = ownerDoc?.defaultView;
    const sel = win?.getSelection?.();

    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const textNode = ownerDoc.createTextNode(sanitized);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      // Enforce maxLength on combined text
      const combined = normalizeText(el.textContent ?? '', multiline, maxLength);
      if (el.textContent !== combined) {
        el.textContent = combined;
      }
    } else {
      const combined = normalizeText(`${el.textContent ?? ''}${sanitized}`, multiline, maxLength);
      el.textContent = combined;
    }
  };

  const handleClick = (e: MouseEvent<HTMLElement>) => {
    // Prevent parent <a> links (like Hero CTAs) from navigating when editing inline
    if (e.currentTarget.closest('a')) {
      e.preventDefault();
    }
  };

  const mergedClassName = [className, 'hp-inline-editable'].filter(Boolean).join(' ');

  return (
    <Tag
      ref={elRef as never}
      id={id}
      className={mergedClassName}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={ariaLabel}
      aria-multiline={multiline ? 'true' : undefined}
      data-testid={testId}
      data-role={dataRole}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onClick={handleClick}
    >
      {value}
    </Tag>
  );
}
