import type { Colors } from "./io.js";
import { createColors } from "./io.js";

type Op = { type: " " | "-" | "+"; line: string; a: number; b: number };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Line diff via LCS. Config/route files are small, so O(n*m) is fine. */
function diffLines(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = lcs[i]!;
    const next = lcs[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ type: " ", line: a[i]!, a: i, b: j });
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) {
      ops.push({ type: "+", line: b[j]!, a: i, b: j });
      j++;
    } else {
      ops.push({ type: "-", line: a[i]!, a: i, b: j });
      i++;
    }
  }
  return ops;
}

/**
 * Unified diff between two texts. `before === null` means the file is new (--- /dev/null).
 * Returns "" when there is no change.
 */
export function unifiedDiff(
  path: string,
  before: string | null,
  after: string,
  opts: { context?: number; colors?: Colors } = {},
): string {
  const context = opts.context ?? 3;
  const c = opts.colors ?? createColors(false);
  if (before === after) return "";
  const a = splitLines(before ?? "");
  const b = splitLines(after);
  const ops = diffLines(a, b);

  const out: string[] = [];
  out.push(c.bold(before === null ? "--- /dev/null" : `--- a/${path}`));
  out.push(c.bold(`+++ b/${path}`));

  // Group changes into hunks with `context` lines around them.
  const changeIdx = ops.map((op, k) => (op.type === " " ? -1 : k)).filter((k) => k >= 0);
  let k = 0;
  while (k < changeIdx.length) {
    const start = Math.max(0, changeIdx[k]! - context);
    let end = Math.min(ops.length - 1, changeIdx[k]! + context);
    while (k + 1 < changeIdx.length && changeIdx[k + 1]! - context <= end + 1) {
      k++;
      end = Math.min(ops.length - 1, changeIdx[k]! + context);
    }
    k++;
    const hunk = ops.slice(start, end + 1);
    const first = hunk[0]!;
    const aCount = hunk.filter((o) => o.type !== "+").length;
    const bCount = hunk.filter((o) => o.type !== "-").length;
    const aStart = aCount === 0 ? first.a : first.a + 1;
    const bStart = bCount === 0 ? first.b : first.b + 1;
    out.push(c.cyan(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`));
    for (const op of hunk) {
      const text = `${op.type}${op.line}`;
      out.push(op.type === "+" ? c.green(text) : op.type === "-" ? c.red(text) : text);
    }
  }
  return out.join("\n") + "\n";
}
