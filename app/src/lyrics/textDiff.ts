/**
 * What editing a song's lines as text changes, line by line: lines whose text is unchanged keep
 * their card (and its word timing) even when lines are added, deleted or moved around them; a
 * changed line between two kept ones rewrites the card at its place; the rest are added or
 * deleted. Pure, for "Edit lyrics as text".
 */
import { formatStamp, type LineData } from "../music/data";

export type TextStep =
  /** Card `from` stays as line `to`; its start changes when `start` differs. */
  | { readonly kind: "keep"; readonly from: number; readonly to: number }
  /** Card `from` becomes line `to` (new text, maybe a new start). */
  | { readonly kind: "rewrite"; readonly from: number; readonly to: number }
  | { readonly kind: "delete"; readonly from: number }
  | { readonly kind: "add"; readonly to: number };

const key = (line: LineData): string => (line.music ? "♪" : line.text.trim());
const stamp = (start: number | null): string => (start === null ? "" : formatStamp(start));

/** Whether line `b` reads and starts as `a` (stamps compared as written, to 1/100 s). */
export function sameLine(a: LineData, b: LineData): boolean {
  return key(a) === key(b) && a.music === b.music && stamp(a.start) === stamp(b.start);
}

/** The steps from the lines `before` (the cards, in order) to the lines `after` (the text). */
export function textSteps(before: readonly LineData[], after: readonly LineData[]): TextStep[] {
  const n = before.length;
  const m = after.length;
  // Longest common run of line texts (LCS), from the end, so the walk below goes forward. A pair
  // that also starts at the same time weighs more: among repeated texts (a chorus) the lines are
  // paired with the ones at their own times, not shifted by one.
  const width = m + 1;
  const run = new Uint32Array((n + 1) * width);
  const weight = (a: LineData, b: LineData) =>
    key(a) !== key(b) ? 0 : stamp(a.start) === stamp(b.start) ? 3 : 2;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const a = before[i];
      const b = after[j];
      const w = a && b ? weight(a, b) : 0;
      const skip = Math.max(run[(i + 1) * width + j] ?? 0, run[i * width + j + 1] ?? 0);
      run[i * width + j] = w > 0 ? Math.max(skip, (run[(i + 1) * width + j + 1] ?? 0) + w) : skip;
    }
  }
  const steps: TextStep[] = [];
  // Unmatched lines between two kept ones: pair them up as rewrites, the extra ones added or deleted.
  let gapOld: number[] = [];
  let gapNew: number[] = [];
  const flush = () => {
    const pairs = Math.min(gapOld.length, gapNew.length);
    for (let k = 0; k < pairs; k++)
      steps.push({ kind: "rewrite", from: gapOld[k] ?? 0, to: gapNew[k] ?? 0 });
    for (const from of gapOld.slice(pairs)) steps.push({ kind: "delete", from });
    for (const to of gapNew.slice(pairs)) steps.push({ kind: "add", to });
    gapOld = [];
    gapNew = [];
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const a = before[i];
    const b = after[j];
    const w = a && b ? weight(a, b) : 0;
    if (a && b && w > 0 && run[i * width + j] === (run[(i + 1) * width + j + 1] ?? 0) + w) {
      flush();
      steps.push({ kind: "keep", from: i, to: j });
      i++;
      j++;
    } else if (
      j >= m ||
      (i < n && (run[(i + 1) * width + j] ?? 0) >= (run[i * width + j + 1] ?? 0))
    ) {
      gapOld.push(i++);
    } else {
      gapNew.push(j++);
    }
  }
  flush();
  return steps;
}

/** The text's lines with each unstamped line given the start of the card it keeps or rewrites. */
export function withKeptStarts(
  before: readonly LineData[],
  after: readonly LineData[],
  steps: readonly TextStep[],
): LineData[] {
  const out = [...after];
  for (const step of steps) {
    if (step.kind === "add" || step.kind === "delete") continue;
    const line = out[step.to];
    const was = before[step.from];
    if (line && was && line.start === null && was.start !== null)
      out[step.to] = { ...line, start: was.start };
  }
  return out;
}

/** How many lines the steps change (kept lines that read and start the same are none). */
export function changedCount(
  before: readonly LineData[],
  after: readonly LineData[],
  steps: readonly TextStep[],
): number {
  return steps.filter((step) => {
    if (step.kind !== "keep") return true;
    const a = before[step.from];
    const b = after[step.to];
    return !a || !b || !sameLine(a, b);
  }).length;
}
