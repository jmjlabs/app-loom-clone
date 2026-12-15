import { describe, expect, test } from "bun:test";
import {
  computeContainRect,
  computeCoverSourceCrop,
  computePipBubbleRect,
  negotiateRecorderMimeType,
} from "../src/compositor";
import {
  clampTrimWindow,
  constrainPlayheadToTrim,
  exportChaptersToWebVtt,
} from "../src/timeline";
import { ClipLibraryStore } from "../src/vault";

describe("Canvas Compositor & Codec Negotiation Math", () => {
  test("selects highest-priority supported MediaRecorder MIME codec", () => {
    const vp8Only = negotiateRecorderMimeType((m) => m === "video/webm;codecs=vp8,opus");
    expect(vp8Only).toBe("video/webm;codecs=vp8,opus");

    const none = negotiateRecorderMimeType(() => false);
    expect(none).toBe("");
  });

  test("computes contain letterboxing, cover square webcam crop, and corner PiP bounds", () => {
    // Ultrawide 2560x1080 screen inside 960x540 (16:9) canvas -> full width 960, height 405, centered y=68
    const contain = computeContainRect(2560, 1080, 960, 540);
    expect(contain.width).toBe(960);
    expect(contain.height).toBe(405);
    expect(contain.y).toBe(68);

    // 1280x720 webcam center-cropped to 1:1 square -> 720x720 centered at x = 280
    const crop = computeCoverSourceCrop(1280, 720, 1.0);
    expect(crop).toEqual({ x: 280, y: 0, width: 720, height: 720 });

    // Bottom-right PiP bubble at 25% of 540px height = 135px diameter, 24px margin
    const pip = computePipBubbleRect(960, 540, {
      corner: "bottom-right",
      shape: "circle",
      sizeRatio: 0.25,
      marginPx: 24,
    });
    expect(pip).toEqual({ x: 960 - 135 - 24, y: 540 - 135 - 24, width: 135, height: 135 });
  });
});

describe("Non-Destructive Trim Timeline, Clip Vault & WebVTT Export", () => {
  test("clamps invalid inverted trim bounds, enforces playhead loop boundary, and shifts WebVTT chapter offsets", async () => {
    // Inverted or out-of-range trim inputs are clamped to >= 0.5s valid window
    const clamped = clampTrimWindow({ inSec: 18, outSec: 12 }, 20);
    expect(clamped.inSec).toBe(18);
    expect(clamped.outSec).toBe(18.5);

    const headBefore = constrainPlayheadToTrim(1.0, { inSec: 3.0, outSec: 12.0 });
    expect(headBefore).toEqual({ clampedSec: 3.0, reachedEnd: false });

    const headPast = constrainPlayheadToTrim(12.2, { inSec: 3.0, outSec: 12.0 });
    expect(headPast).toEqual({ clampedSec: 12.0, reachedEnd: true });

    // Vault persistence + sorted chapters/comments + WebVTT relative timestamp generation
    const store = new ClipLibraryStore(false);
    const clip = await store.saveClip({
      title: "Release Demo",
      mimeType: "video/webm",
      durationSec: 30,
      blob: new Blob(["fake-webm-bytes"], { type: "video/webm" }),
    });

    await store.addChapter(clip.id, 15, "SQLite WAL Benchmark");
    await store.addChapter(clip.id, 6, "Architecture Overview");
    const trimmed = await store.updateTrim(clip.id, { inSec: 5, outSec: 25 });

    // Chapters at 6s and 15s fall inside [5s, 25s] -> shifted to 01.000s and 10.000s in WebVTT!
    const vtt = exportChaptersToWebVtt(trimmed.chapters, trimmed.trim);
    expect(vtt).toContain("WEBVTT");
    expect(vtt).toContain("00:00:01.000 --> 00:00:10.000\nArchitecture Overview");
    expect(vtt).toContain("00:00:10.000 --> 00:00:20.000\nSQLite WAL Benchmark");

    await store.addComment(clip.id, { timestampSec: 12.5, author: "Jinto", body: "Clean latency curve" });
    await store.addComment(clip.id, { timestampSec: 7.0, author: "Peer", body: "Intro note" });
    const meta = store.getMeta(clip.id)!;
    expect(meta.comments.map((c) => c.timestampSec)).toEqual([7.0, 12.5]);
  });
});
