// Pure LCS line diff + live {{VARIABLE}} interpolation utility (#3477 Step 4).

export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

/**
 * Compute an exact Longest Common Subsequence (LCS) line diff between `beforeText`
 * and `afterText`. Bounded to 400 lines per side to keep UI rendering instant.
 */
export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = String(beforeText || '').split('\n').slice(0, 400);
  const b = String(afterText || '').split('\n').slice(0, 400);
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', text: a[i] });
      i++;
    } else {
      lines.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) {
    lines.push({ type: 'del', text: a[i++] });
  }
  while (j < n) {
    lines.push({ type: 'add', text: b[j++] });
  }
  return lines;
}

/**
 * Live-interpolate {{VARIABLE}} placeholders without mutating the base template.
 * Unfilled variables stay visibly highlighted as {{VARIABLE}}.
 */
export function interpolateVariables(template: string, values: Record<string, string>): string {
  if (!template) return '';
  return template.replace(/\{\{([A-Z][A-Z0-9_]{1,40})\}\}/g, (match, key: string) => {
    const val = values[key];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : match;
  });
}
