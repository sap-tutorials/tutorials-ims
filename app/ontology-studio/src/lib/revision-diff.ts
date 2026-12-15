export interface DiffLine {
  type: 'context' | 'add' | 'remove' | 'hunk';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface LineDiffResult {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  hasChanges: boolean;
}

const MAX_LCS_CELLS = 400_000;

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').split('\n');
}

/**
 * Compute a unified line-by-line diff between an older revision (`oldText`) and
 * the current buffer (`newText`) using exact LCS (with a fast prefix/suffix fallback
 * for very large documents so UI rendering never stalls).
 */
export function computeLineDiff(
  oldText: string,
  newText: string,
  contextLines = 3
): LineDiffResult {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  if (oldLines.length === newLines.length && oldLines.every((l, i) => l === newLines[i])) {
    return {
      lines: oldLines.map((text, idx) => ({
        type: 'context',
        oldLine: idx + 1,
        newLine: idx + 1,
        text,
      })),
      addedCount: 0,
      removedCount: 0,
      unchangedCount: oldLines.length,
      hasChanges: false,
    };
  }

  // Trim identical leading and trailing lines first to keep the DP table tiny
  let prefixLen = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const midOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const midNew = newLines.slice(prefixLen, newLines.length - suffixLen);

  const rawOps: DiffLine[] = [];

  for (let i = 0; i < prefixLen; i++) {
    rawOps.push({
      type: 'context',
      oldLine: i + 1,
      newLine: i + 1,
      text: oldLines[i],
    });
  }

  if (midOld.length * midNew.length <= MAX_LCS_CELLS) {
    const m = midOld.length;
    const n = midNew.length;
    const dp = new Uint32Array((m + 1) * (n + 1));
    const stride = n + 1;

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        rawOps.push({
          type: 'context',
          oldLine: prefixLen + i + 1,
          newLine: prefixLen + j + 1,
          text: midOld[i],
        });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        rawOps.push({
          type: 'remove',
          oldLine: prefixLen + i + 1,
          newLine: null,
          text: midOld[i],
        });
        i++;
      } else {
        rawOps.push({
          type: 'add',
          oldLine: null,
          newLine: prefixLen + j + 1,
          text: midNew[j],
        });
        j++;
      }
    }
    while (i < m) {
      rawOps.push({
        type: 'remove',
        oldLine: prefixLen + i + 1,
        newLine: null,
        text: midOld[i],
      });
      i++;
    }
    while (j < n) {
      rawOps.push({
        type: 'add',
        oldLine: null,
        newLine: prefixLen + j + 1,
        text: midNew[j],
      });
      j++;
    }
  } else {
    // Fallback for huge diffs: emit removed middle block then added middle block
    for (let i = 0; i < midOld.length; i++) {
      rawOps.push({
        type: 'remove',
        oldLine: prefixLen + i + 1,
        newLine: null,
        text: midOld[i],
      });
    }
    for (let j = 0; j < midNew.length; j++) {
      rawOps.push({
        type: 'add',
        oldLine: null,
        newLine: prefixLen + j + 1,
        text: midNew[j],
      });
    }
  }

  for (let k = 0; k < suffixLen; k++) {
    const oldIdx = oldLines.length - suffixLen + k;
    const newIdx = newLines.length - suffixLen + k;
    rawOps.push({
      type: 'context',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: oldLines[oldIdx],
    });
  }

  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;
  for (const op of rawOps) {
    if (op.type === 'add') addedCount++;
    else if (op.type === 'remove') removedCount++;
    else unchangedCount++;
  }

  // Collapse long unchanged context runs around hunks
  const keep = new Uint8Array(rawOps.length);
  for (let idx = 0; idx < rawOps.length; idx++) {
    if (rawOps[idx].type !== 'context') {
      const start = Math.max(0, idx - contextLines);
      const end = Math.min(rawOps.length - 1, idx + contextLines);
      for (let k = start; k <= end; k++) keep[k] = 1;
    }
  }

  const lines: DiffLine[] = [];
  let inGap = false;
  let skipped = 0;
  for (let idx = 0; idx < rawOps.length; idx++) {
    if (keep[idx]) {
      if (inGap && skipped > 0) {
        lines.push({
          type: 'hunk',
          oldLine: null,
          newLine: null,
          text: `@@ … ${skipped} unchanged ${skipped === 1 ? 'line' : 'lines'} … @@`,
        });
        skipped = 0;
        inGap = false;
      }
      lines.push(rawOps[idx]);
    } else {
      inGap = true;
      skipped++;
    }
  }
  if (inGap && skipped > 0) {
    lines.push({
      type: 'hunk',
      oldLine: null,
      newLine: null,
      text: `@@ … ${skipped} unchanged ${skipped === 1 ? 'line' : 'lines'} … @@`,
    });
  }

  return {
    lines,
    addedCount,
    removedCount,
    unchangedCount,
    hasChanges: addedCount > 0 || removedCount > 0,
  };
}
