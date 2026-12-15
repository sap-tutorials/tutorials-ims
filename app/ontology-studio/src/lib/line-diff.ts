/**
 * Compute a minimal single-range line edit transforming `prevText` into `nextText`.
 * Used by Monaco `executeEdits('ontology-ui', edits)` so UI-originated Turtle
 * updates preserve unchanged lines, cursor stability, and the editor undo stack
 * instead of clobbering the whole model via `setValue()` (#3473 §7.2).
 */

export interface LineRangeEdit {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  text: string;
}

export function computeMinimalLineEdit(prevText: string, nextText: string): LineRangeEdit | null {
  const a = prevText.replace(/\r\n/g, '\n');
  const b = nextText.replace(/\r\n/g, '\n');
  if (a === b) return null;

  const prevLines = a.split('\n');
  const nextLines = b.split('\n');

  let prefix = 0;
  const minLen = Math.min(prevLines.length, nextLines.length);
  while (prefix < minLen && prevLines[prefix] === nextLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prevLines[prevLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const prevEndIdx = prevLines.length - suffix; // exclusive
  const nextEndIdx = nextLines.length - suffix; // exclusive

  // Case 1: Pure insertion (prevEndIdx === prefix)
  if (prevEndIdx === prefix) {
    const insertedLines = nextLines.slice(prefix, nextEndIdx);
    if (prefix === 0) {
      return {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
        text: `${insertedLines.join('\n')}\n`,
      };
    }
    const anchorLine = prevLines[prefix - 1];
    return {
      startLineNumber: prefix,
      startColumn: anchorLine.length + 1,
      endLineNumber: prefix,
      endColumn: anchorLine.length + 1,
      text: `\n${insertedLines.join('\n')}`,
    };
  }

  // Case 2: Pure deletion (nextEndIdx === prefix)
  if (nextEndIdx === prefix) {
    if (prefix > 0) {
      const anchorLine = prevLines[prefix - 1];
      const lastDeletedLine = prevLines[prevEndIdx - 1];
      return {
        startLineNumber: prefix,
        startColumn: anchorLine.length + 1,
        endLineNumber: prevEndIdx,
        endColumn: lastDeletedLine.length + 1,
        text: '',
      };
    }
    return {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: prevEndIdx + 1,
      endColumn: 1,
      text: '',
    };
  }

  // Case 3: Replacement of [prefix, prevEndIdx) with nextLines[prefix, nextEndIdx)
  const lastPrevLine = prevLines[prevEndIdx - 1];
  return {
    startLineNumber: prefix + 1,
    startColumn: 1,
    endLineNumber: prevEndIdx,
    endColumn: lastPrevLine.length + 1,
    text: nextLines.slice(prefix, nextEndIdx).join('\n'),
  };
}

/**
 * Pure helper to apply a `LineRangeEdit` to a string (used in unit tests to verify
 * exact round-trip equivalence with Monaco's `executeEdits`).
 */
export function applyLineRangeEdit(source: string, edit: LineRangeEdit | null): string {
  if (!edit) return source;
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }
  const startOffset = (lineOffsets[edit.startLineNumber - 1] ?? source.length) + (edit.startColumn - 1);
  const endOffset = (lineOffsets[edit.endLineNumber - 1] ?? source.length) + (edit.endColumn - 1);
  return source.slice(0, startOffset) + edit.text + source.slice(endOffset);
}
