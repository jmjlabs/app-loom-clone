import type { ChapterMarker, TimedComment, TrimWindow } from "./types";

const MIN_CLIP_SPAN_SEC = 0.5;

/**
 * Clamps and validates a non-destructive `[inSec, outSec]` trim window against
 * raw media `durationSec`, enforcing a minimum playable span of `0.5s`.
 */
export function clampTrimWindow(raw: TrimWindow, durationSec: number): TrimWindow {
  const safeDur = Math.max(MIN_CLIP_SPAN_SEC, Number.isFinite(durationSec) ? durationSec : MIN_CLIP_SPAN_SEC);
  let inSec = Math.max(0, Math.min(safeDur - MIN_CLIP_SPAN_SEC, raw.inSec));
  let outSec = Math.max(inSec + MIN_CLIP_SPAN_SEC, Math.min(safeDur, raw.outSec));

  if (outSec - inSec < MIN_CLIP_SPAN_SEC) {
    inSec = Math.max(0, outSec - MIN_CLIP_SPAN_SEC);
  }

  return {
    inSec: Number(inSec.toFixed(3)),
    outSec: Number(outSec.toFixed(3)),
  };
}

export function effectiveTrimDuration(trim: TrimWindow): number {
  return Number(Math.max(0, trim.outSec - trim.inSec).toFixed(3));
}

/**
 * Clamps playback head `currentSec` inside the active trim range `[inSec, outSec]`.
 */
export function constrainPlayheadToTrim(
  currentSec: number,
  trim: TrimWindow
): { clampedSec: number; reachedEnd: boolean } {
  if (currentSec < trim.inSec) {
    return { clampedSec: trim.inSec, reachedEnd: false };
  }
  if (currentSec >= trim.outSec) {
    return { clampedSec: trim.outSec, reachedEnd: true };
  }
  return { clampedSec: currentSec, reachedEnd: false };
}

export function formatTimestampMmSs(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatWebVttTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hrs = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

export function sortChapters(chapters: ReadonlyArray<ChapterMarker>): ChapterMarker[] {
  return [...chapters].sort((a, b) => a.timestampSec - b.timestampSec);
}

export function sortComments(comments: ReadonlyArray<TimedComment>): TimedComment[] {
  return [...comments].sort(
    (a, b) => a.timestampSec - b.timestampSec || a.createdAt - b.createdAt
  );
}

/**
 * Exports chapter markers into a W3C WebVTT (`WEBVTT`) chapter track file
 * shifted relative to `trim.inSec` so HTML5 `<track kind="chapters">` players synchronize cleanly.
 */
export function exportChaptersToWebVtt(
  chapters: ReadonlyArray<ChapterMarker>,
  trim: TrimWindow
): string {
  const active = sortChapters(chapters).filter(
    (c) => c.timestampSec >= trim.inSec && c.timestampSec < trim.outSec
  );

  const lines: string[] = ["WEBVTT", ""];

  for (let i = 0; i < active.length; i++) {
    const curr = active[i]!;
    const next = active[i + 1];
    const relStart = Math.max(0, curr.timestampSec - trim.inSec);
    const relEnd = Math.max(
      relStart + 0.5,
      (next ? Math.min(trim.outSec, next.timestampSec) : trim.outSec) - trim.inSec
    );

    lines.push(
      `${i + 1}`,
      `${formatWebVttTimestamp(relStart)} --> ${formatWebVttTimestamp(relEnd)}`,
      curr.title.replace(/\r?\n/g, " ").trim() || `Chapter ${i + 1}`,
      ""
    );
  }

  return lines.join("\n");
}
