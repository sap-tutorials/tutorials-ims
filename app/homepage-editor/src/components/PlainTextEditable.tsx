import {
  useEffect,
  useRef,
  useState,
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
  /** When false (default), clearing or entering whitespace-only restores `value` without committing. */
  allowEmpty?: boolean;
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
  allowEmpty = false,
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
  const [blurSyncCount, setBlurSyncCount] = useState(0);

  // Keep DOM text synchronized with store value (handles Undo/Redo, Inspector edits,
  // and any parent updater that rejects or normalizes an edit back to `value`).
  useEffect(() => {
    const el = elRef.current;
    if (!interactive || !el || isFocusedRef.current) return;
    if (el.textContent !== value) {
      el.textContent = value;
    }
  }, [value, interactive, blurSyncCount]);

  const Tag = as;

  if (!interactive) {
    // When rendered statically as a bare unstyled span, emit direct text so
    // non-interactive React Canvas matches zero-React SSR outerHTML 1:1.
    if (as === 'span' && !className && !id && !dataRole) {
      return <>{value}</>;
    }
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
    const trimmed = normalizeText(raw, multiline, maxLength).trim();

    if (!allowEmpty && trimmed === '') {
      el.textContent = value;
      return;
    }

    if (trimmed === value.trim()) {
      if (el.textContent !== value) {
        el.textContent = value;
      }
      return;
    }

    el.textContent = trimmed;
    onCommit(trimmed);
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
      if (elRef.current && elRef.current.textContent !== value) {
        elRef.current.textContent = value;
      }
      return;
    }
    if (committedOnEnterRef.current) {
      committedOnEnterRef.current = false;
      setBlurSyncCount((c) => c + 1);
      return;
    }
    commitCurrentText();
    // Ensure DOM text resyncs to canonical `value` even if parent normalized/rejected the commit
    setBlurSyncCount((c) => c + 1);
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
