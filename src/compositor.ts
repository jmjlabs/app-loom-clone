import type { PipLayoutConfig, Rect } from "./types";

export const CANDIDATE_MIME_TYPES: ReadonlyArray<string> = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
];

/**
 * Negotiates the highest-efficiency supported `MediaRecorder` MIME container/codec
 * using an injected capability predicate (`MediaRecorder.isTypeSupported` in browsers).
 */
export function negotiateRecorderMimeType(
  isSupported: (mime: string) => boolean
): string {
  for (const candidate of CANDIDATE_MIME_TYPES) {
    try {
      if (isSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Continue fallback scan
    }
  }
  return "";
}

/**
 * Computes aspect-ratio-preserving `contain` letterbox destination rectangle
 * for rendering a screen/window feed onto a fixed `canvasW x canvasH` stage.
 */
export function computeContainRect(
  sourceW: number,
  sourceH: number,
  canvasW: number,
  canvasH: number
): Rect {
  if (sourceW <= 0 || sourceH <= 0 || canvasW <= 0 || canvasH <= 0) {
    return { x: 0, y: 0, width: Math.max(0, canvasW), height: Math.max(0, canvasH) };
  }

  const scale = Math.min(canvasW / sourceW, canvasH / sourceH);
  const width = Math.round(sourceW * scale);
  const height = Math.round(sourceH * scale);
  const x = Math.round((canvasW - width) / 2);
  const y = Math.round((canvasH - height) / 2);

  return { x, y, width, height };
}

/**
 * Computes center-cropped `cover` source crop rectangle so non-square 16:9 webcam feeds
 * fill a square/circular Picture-in-Picture bubble without facial aspect distortion.
 */
export function computeCoverSourceCrop(
  sourceW: number,
  sourceH: number,
  targetAspect = 1.0
): Rect {
  if (sourceW <= 0 || sourceH <= 0 || targetAspect <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const srcAspect = sourceW / sourceH;
  if (srcAspect > targetAspect) {
    const cropW = Math.round(sourceH * targetAspect);
    const x = Math.round((sourceW - cropW) / 2);
    return { x, y: 0, width: cropW, height: sourceH };
  }

  const cropH = Math.round(sourceW / targetAspect);
  const y = Math.round((sourceH - cropH) / 2);
  return { x: 0, y, width: sourceW, height: cropH };
}

/**
 * Computes the exact bounding square for the Picture-in-Picture webcam bubble
 * anchored in any of the four stage corners with clamped size & margin bounds.
 */
export function computePipBubbleRect(
  canvasW: number,
  canvasH: number,
  config: PipLayoutConfig
): Rect {
  const clampedRatio = Math.max(0.14, Math.min(0.4, config.sizeRatio));
  const diameter = Math.round(Math.min(canvasW, canvasH) * clampedRatio);
  const margin = Math.max(8, Math.min(64, Math.round(config.marginPx)));

  const x =
    config.corner === "bottom-left" || config.corner === "top-left"
      ? margin
      : Math.max(margin, canvasW - diameter - margin);

  const y =
    config.corner === "top-left" || config.corner === "top-right"
      ? margin
      : Math.max(margin, canvasH - diameter - margin);

  return { x, y, width: diameter, height: diameter };
}
