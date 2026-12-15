export type CaptureSourceMode = "screen_cam" | "screen_only" | "cam_only" | "synthetic_demo";
export type PipCorner = "bottom-left" | "bottom-right" | "top-left" | "top-right";
export type PipShape = "circle" | "rounded";
export type RecorderState = "IDLE" | "COUNTDOWN" | "RECORDING" | "PAUSED";

export interface PipLayoutConfig {
  corner: PipCorner;
  shape: PipShape;
  /** Fraction of canvas height (0.14 .. 0.35) */
  sizeRatio: number;
  marginPx: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ChapterMarker {
  id: string;
  timestampSec: number;
  title: string;
}

export interface TimedComment {
  id: string;
  timestampSec: number;
  author: string;
  body: string;
  reaction: string;
  createdAt: number;
}

export interface TrimWindow {
  inSec: number;
  outSec: number;
}

export interface VideoClipMetadata {
  id: string;
  title: string;
  mimeType: string;
  durationSec: number;
  sizeBytes: number;
  trim: TrimWindow;
  chapters: ChapterMarker[];
  comments: TimedComment[];
  createdAt: number;
}
