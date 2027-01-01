import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';

export interface TerminalLine {
  text: string;
  ansiKind?: 'info' | 'success' | 'warn' | 'error' | 'dim' | 'cmd' | 'json';
}

export interface TerminalEmulatorProps {
  mode?: 'platform' | 'cap-repl';
  prompt?: string;
  history: string[];
  transcript: Array<{ command?: string; prompt?: string; lines: TerminalLine[] }>;
  busy?: boolean;
  quickCommands?: Array<{ label: string; command: string }>;
  onExecute: (command: string) => Promise<void> | void;
  onComplete?: (prefix: string) => Promise<string[]> | string[];
  onClear: () => void;
  onResetSession?: () => void;
}

const DEFAULT_PLATFORM_QUICK_COMMANDS: Array<{ label: string; command: string }> = [
  {
    label: 'btp subaccounts | jq',
    command: "btp --format json list accounts/subaccount | jq '.subaccounts[].displayName'",
  },
  { label: 'cf apps', command: 'cf apps' },
  { label: 'cf env bookshop-srv', command: 'cf env bookshop-srv' },
  { label: 'kubectl get deployments', command: 'kubectl get deployments' },
  { label: 'aem queues', command: 'aem queues' },
  { label: 'hana-cli tables', command: 'hana-cli tables' },
  { label: 'mbt build', command: 'mbt build' },
];

const DEFAULT_CAP_REPL_QUICK_COMMANDS: Array<{ label: string; command: string }> = [
  { label: 'SELECT Books', command: 'await SELECT.from(Books)' },
  { label: '.entities', command: '.entities' },
  { label: '.services', command: '.services' },
  { label: 'COUNT Books', command: 'await SELECT.one`count(*) as count`.from(Books)' },
];

const ANSI_COLORS: Record<NonNullable<TerminalLine['ansiKind']>, string> = {
  info: '#d6e1ec',
  success: '#56d364',
  warn: '#e3b341',
  error: '#ff7b72',
  dim: '#8b949e',
  cmd: '#79c0ff',
  json: '#d6e1ec',
};

const JSON_TOKEN_RE =
  /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]/g;

function renderJsonTinted(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  JSON_TOKEN_RE.lastIndex = 0;

  while ((match = JSON_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const [token, strLit, keyColon, boolOrNull] = match;
    let color = '#8b949e';
    if (strLit !== undefined) {
      if (keyColon) {
        parts.push(
          <span key={`k-${keyIdx++}`} style={{ color: '#79c0ff' }}>
            {strLit}
          </span>
        );
        parts.push(
          <span key={`c-${keyIdx++}`} style={{ color: '#8b949e' }}>
            {keyColon}
          </span>
        );
        lastIndex = match.index + token.length;
        continue;
      }
      color = '#a5d6ff';
    } else if (boolOrNull !== undefined) {
      color = '#ffa657';
    } else if (/^-?\d/.test(token)) {
      color = '#7ee787';
    }
    parts.push(
      <span key={`t-${keyIdx++}`} style={{ color }}>
        {token}
      </span>
    );
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts.length > 0 ? parts : text;
}

function longestCommonPrefix(values: string[]): string {
  if (values.length === 0) return '';
  let prefix = values[0];
  for (let i = 1; i < values.length; i++) {
    while (prefix.length > 0 && !values[i].startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
    }
  }
  return prefix;
}

function applyCompletion(currentInput: string, candidate: string): string {
  if (!currentInput) return candidate;
  if (candidate.startsWith(currentInput) || candidate.includes(' ')) {
    return candidate;
  }
  const lastSpace = currentInput.lastIndexOf(' ');
  if (lastSpace === -1) {
    return candidate;
  }
  return `${currentInput.slice(0, lastSpace + 1)}${candidate}`;
}

export function TerminalEmulator({
  mode = 'platform',
  prompt,
  history,
  transcript,
  busy = false,
  quickCommands,
  onExecute,
  onComplete,
  onClear,
  onResetSession,
}: TerminalEmulatorProps) {
  const effectivePrompt =
    prompt ?? (mode === 'cap-repl' ? 'cds >' : 'developer@sap-platform:~/workspace $');

  const effectiveQuickCommands = useMemo(
    () =>
      quickCommands ??
      (mode === 'cap-repl' ? DEFAULT_CAP_REPL_QUICK_COMMANDS : DEFAULT_PLATFORM_QUICK_COMMANDS),
    [mode, quickCommands]
  );

  const [input, setInput] = useState('');
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const [draftBeforeHistory, setDraftBeforeHistory] = useState('');
  const [completions, setCompletions] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = scrollBodyRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [transcript, completions, busy]);

  const submitCommand = async (rawCommand: string) => {
    const trimmed = rawCommand.trim();
    if (!trimmed || busy) return;
    setInput('');
    setHistoryCursor(null);
    setDraftBeforeHistory('');
    setCompletions([]);
    await onExecute(trimmed);
    inputRef.current?.focus();
  };

  const handleCopyOutput = async () => {
    const text = transcript
      .map((entry) => {
        const header = entry.command ? `${entry.prompt ?? effectivePrompt} ${entry.command}\n` : '';
        const body = entry.lines.map((l) => l.text).join('\n');
        return `${header}${body}`;
      })
      .join('\n')
      .trim();

    if (!text) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  const handleKeyDown = async (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      setCompletions([]);
      onClear();
      return;
    }

    if (e.key === 'Escape') {
      if (completions.length > 0) {
        e.preventDefault();
        setCompletions([]);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      await submitCommand(input);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      if (historyCursor === null) {
        setDraftBeforeHistory(input);
        const nextIdx = history.length - 1;
        setHistoryCursor(nextIdx);
        setInput(history[nextIdx]);
      } else if (historyCursor > 0) {
        const nextIdx = historyCursor - 1;
        setHistoryCursor(nextIdx);
        setInput(history[nextIdx]);
      }
      setCompletions([]);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyCursor === null) return;
      if (historyCursor < history.length - 1) {
        const nextIdx = historyCursor + 1;
        setHistoryCursor(nextIdx);
        setInput(history[nextIdx]);
      } else {
        setHistoryCursor(null);
        setInput(draftBeforeHistory);
      }
      setCompletions([]);
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      if (!onComplete || busy) return;
      try {
        const matches = await onComplete(input);
        if (!Array.isArray(matches) || matches.length === 0) {
          setCompletions([]);
          return;
        }
        if (matches.length === 1) {
          setInput(applyCompletion(input, matches[0]));
          setCompletions([]);
          return;
        }
        const common = longestCommonPrefix(matches);
        const expanded = applyCompletion(input, common);
        if (expanded.length > input.length) {
          setInput(expanded);
        }
        setCompletions(matches);
      } catch {
        setCompletions([]);
      }
    }
  };

  const containerStyle: CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 280,
    borderRadius: 8,
    overflow: 'hidden',
    border: '1px solid #263241',
    background: '#0d1117',
    color: '#e6edf3',
    fontFamily: 'var(--ide-mono)',
  };

  const headerStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: '7px 12px',
    background: '#161b22',
    borderBottom: '1px solid #263241',
    flexWrap: 'wrap',
  };

  const quickBarStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    padding: '6px 12px',
    background: '#121820',
    borderBottom: '1px solid #212b36',
  };

  const quickChipStyle: CSSProperties = {
    padding: '2px 8px',
    borderRadius: 12,
    border: '1px solid #303d4d',
    background: '#1b2430',
    color: '#c9d1d9',
    fontSize: 11,
    fontFamily: 'var(--ide-mono)',
    cursor: busy ? 'not-allowed' : 'pointer',
    opacity: busy ? 0.55 : 1,
  };

  const bodyStyle: CSSProperties = {
    flex: 1,
    overflowY: 'auto',
    padding: '10px 12px',
    fontSize: 12.5,
    lineHeight: 1.55,
    minHeight: 0,
  };

  const inputRowStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 12px',
    borderTop: '1px solid #212b36',
    background: '#0b0f14',
  };

  return (
    <section
      style={containerStyle}
      aria-label={mode === 'cap-repl' ? 'CAP Interactive REPL' : 'SAP Business AI Platform Terminal'}
      data-testid="terminal-emulator"
    >
      {/* Top Terminal Title Bar */}
      <div style={headerStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            aria-hidden="true"
            style={{
              width: 9,
              height: 9,
              borderRadius: '50%',
              background: busy ? '#e3b341' : '#56d364',
              boxShadow: busy ? '0 0 6px #e3b341' : '0 0 6px #56d364',
              display: 'inline-block',
            }}
          />
          <strong style={{ fontSize: 12, color: '#e6edf3', letterSpacing: '0.02em' }}>
            {mode === 'cap-repl' ? 'CAP Interactive REPL' : 'SAP Business AI Platform CLI'}
          </strong>
          <Tag design={busy ? 'Critical' : 'Positive'} hideStateIcon>
            {busy ? 'Running' : 'Ready'}
          </Tag>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Button
            design="Transparent"
            onClick={() => void handleCopyOutput()}
            disabled={transcript.length === 0}
            data-testid="terminal-copy-btn"
          >
            {copied ? 'Copied' : 'Copy Output'}
          </Button>
          <Button
            design="Transparent"
            onClick={() => {
              setCompletions([]);
              onClear();
            }}
            data-testid="terminal-clear-btn"
          >
            Clear
          </Button>
          {onResetSession && (
            <Button
              design="Transparent"
              disabled={busy}
              onClick={() => {
                setCompletions([]);
                onResetSession();
              }}
              data-testid="terminal-reset-btn"
            >
              Reset Session
            </Button>
          )}
        </div>
      </div>

      {/* Quick Command Chips */}
      {effectiveQuickCommands.length > 0 && (
        <div style={quickBarStyle} aria-label="Quick CLI Commands">
          <span style={{ fontSize: 10.5, color: '#8b949e', fontWeight: 600, marginRight: 2 }}>
            QUICK:
          </span>
          {effectiveQuickCommands.map((qc) => (
            <button
              key={`${qc.label}-${qc.command}`}
              type="button"
              style={quickChipStyle}
              disabled={busy}
              title={qc.command}
              onClick={() => void submitCommand(qc.command)}
              data-testid="terminal-quick-chip"
            >
              $ {qc.label}
            </button>
          ))}
        </div>
      )}

      {/* Scrollable Transcript Output */}
      <div
        ref={scrollBodyRef}
        style={bodyStyle}
        data-testid="terminal-transcript"
        onClick={() => {
          const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
          if (!sel) inputRef.current?.focus();
        }}
      >
        {transcript.length === 0 ? (
          <div style={{ color: '#8b949e', fontSize: 12 }}>
            {mode === 'cap-repl'
              ? 'CAP REPL ready on SAP Business AI Platform. Type CQL queries or press Tab for completions.'
              : 'SAP Business AI Platform CLI ready. Run btp, cf, mbt, kubectl, hana-cli, aem, curl, or jq commands. Use ↑/↓ for history, Tab to complete, Ctrl+L to clear.'}
          </div>
        ) : (
          transcript.map((entry, entryIdx) => (
            <div key={entryIdx} style={{ marginBottom: 8 }}>
              {entry.command !== undefined && (
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  <span style={{ color: '#56d364', fontWeight: 700, marginRight: 8 }}>
                    {entry.prompt ?? effectivePrompt}
                  </span>
                  <span style={{ color: ANSI_COLORS.cmd, fontWeight: 600 }}>{entry.command}</span>
                </div>
              )}
              {entry.lines.map((line, lineIdx) => {
                const kind = line.ansiKind ?? 'info';
                return (
                  <div
                    key={lineIdx}
                    data-ansi-kind={kind}
                    style={{
                      color: ANSI_COLORS[kind],
                      fontWeight: kind === 'cmd' ? 600 : 400,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {kind === 'json' ? renderJsonTinted(line.text) : line.text}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Tab Autocomplete Suggestions Tray */}
      {completions.length > 0 && (
        <div
          data-testid="terminal-completions"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
            padding: '6px 12px',
            background: '#161f2b',
            borderTop: '1px solid #263241',
            fontSize: 11.5,
          }}
        >
          <span style={{ color: '#8b949e', fontSize: 11 }}>Completions (Tab):</span>
          {completions.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                setInput(applyCompletion(input, item));
                setCompletions([]);
                inputRef.current?.focus();
              }}
              style={{
                padding: '2px 7px',
                borderRadius: 4,
                border: '1px solid #388bfd',
                background: 'rgba(56, 139, 253, 0.14)',
                color: '#79c0ff',
                fontFamily: 'var(--ide-mono)',
                fontSize: 11.5,
                cursor: 'pointer',
              }}
            >
              {item}
            </button>
          ))}
        </div>
      )}

      {/* Interactive Command Prompt Input */}
      <div style={inputRowStyle}>
        <span
          style={{
            color: '#56d364',
            fontWeight: 700,
            fontSize: 12.5,
            whiteSpace: 'nowrap',
            userSelect: 'none',
          }}
          data-testid="terminal-prompt"
        >
          {effectivePrompt}
        </span>
        <input
          ref={inputRef}
          type="text"
          aria-label={mode === 'cap-repl' ? 'CAP REPL expression' : 'Terminal command input'}
          value={input}
          disabled={busy}
          onChange={(e) => {
            setInput(e.target.value);
            setHistoryCursor(null);
            if (completions.length > 0) setCompletions([]);
          }}
          onKeyDown={(e) => void handleKeyDown(e)}
          placeholder={
            mode === 'cap-repl'
              ? 'await SELECT.from(Books)  (Tab to complete)'
              : 'Enter command... (↑/↓ history · Tab complete · Ctrl+L clear)'
          }
          spellCheck={false}
          autoComplete="off"
          data-testid="terminal-input"
          style={{
            flex: 1,
            minWidth: 0,
            border: 'none',
            outline: 'none',
            background: 'transparent',
            color: '#e6edf3',
            fontFamily: 'var(--ide-mono)',
            fontSize: 12.5,
          }}
        />
      </div>
    </section>
  );
}
