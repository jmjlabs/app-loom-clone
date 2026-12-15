# app-loom-clone

Browser-native asynchronous screen, webcam Picture-in-Picture (PiP), and audio capture studio built with strict TypeScript and Bun, featuring a real-time 30 fps Canvas 2D multi-stream compositor, codec fallback negotiation, non-destructive trim & chapter timelines, W3C WebVTT chapter export, and an IndexedDB persistent clip vault.

Live Demo: `https://jmjlabs.github.io/app-loom-clone/`

---

## System Intention & Functional Specification

The engineering goal of `app-loom-clone` is to build a zero-backend asynchronous video walkthrough recorder and review workbench directly atop browser media primitives (`getDisplayMedia`, `getUserMedia`, `HTMLCanvasElement.captureStream`, `MediaRecorder`, and `IndexedDB`):

1. **Real-Time Multi-Stream Canvas 2D Compositor:** Composites arbitrary-aspect-ratio screen captures (`contain` letterboxing) with a center-cropped (`cover`) circular webcam speaker bubble anchored in any of the four viewport corners, plus a built-in **Synthetic Telemetry Stream** mode so visitors on GitHub Pages can record and edit clips immediately without granting OS screen-capture permissions.
2. **Codec Fallback Negotiation & Pause-Aware Recording Clock:** Probes `MediaRecorder.isTypeSupported` in priority order (`vp9,opus` $	o$ `vp8,opus` $	o$ `video/webm` $	o$ `video/mp4`) and tracks exact active recording duration across multiple `pause()` / `resume()` intervals.
3. **IndexedDB Binary Clip Vault:** Persists recorded `.webm` binary `Blob` payloads alongside structured clip metadata in separate IndexedDB object stores (`blobs` and `meta`) so listing clips never loads multi-megabyte video buffers into memory until playback.
4. **Non-Destructive Trim Window & Variable-Speed Review Player:** Enforces clamped `[inSec, outSec]` playback boundaries (`>= 0.5s` minimum span) and variable playback rates (`1.0x`–`2.0x`) without re-encoding video frames in JavaScript.
5. **Time-Coded Viewer Reactions, Chapter Markers & WebVTT Export:** Supports playhead-anchored emoji reactions/comments, chronological chapter markers, `.webm` raw download, and trim-shifted W3C `WEBVTT` chapter track export.

---

## Architecture & Data Flow

```text
+-----------------------+   +-----------------------+   +----------------------+
|   getDisplayMedia()   |   |    getUserMedia()     |   |  Synthetic Telemetry |
| (Screen Video+Audio)  |   | (Webcam + Mic Audio)  |   |  Generator (No-Perm) |
+-----------+-----------+   +-----------+-----------+   +----------+-----------+
            |                           |                          |
            +-------------+-------------+--------------------------+
                          |
                          v
+------------------------------------------------------------------------------+
|                  Canvas 2D Compositor (960x540 @ 30 fps)                     |
|  - Screen feed: aspect-ratio-preserving `contain` letterbox rect             |
|  - Webcam PiP:  1:1 `cover` center-crop + circular clip mask + corner anchor |
|  - Output:      canvas.captureStream(30) + mixed Audio MediaStreamTrack      |
+-------------------------------------+----------------------------------------+
                                      |
                                      v
+------------------------------------------------------------------------------+
|             MediaRecorder (VP9/VP8 Opus) -> ClipLibraryStore                 |
|  - IndexedDB `blobs` store (raw WebM) + `meta` store (Trim, Chapters, Notes) |
|  - Review Player: [inSec, outSec] playhead clamping + WebVTT (.vtt) exporter |
+------------------------------------------------------------------------------+
```

---

## Module Responsibilities

| Module | Path | Responsibility |
| :--- | :--- | :--- |
| **Types & Contracts** | `src/types.ts` | Capture modes, PiP geometry schemas, `TrimWindow`, `ChapterMarker`, `TimedComment`, and `VideoClipMetadata`. |
| **Stream Compositor Math** | `src/compositor.ts` | `MediaRecorder` MIME negotiation, `contain` screen scaling, `cover` 1:1 webcam cropping, and 4-corner PiP layout calculation. |
| **Timeline & WebVTT** | `src/timeline.ts` | Non-destructive `[inSec, outSec]` trim clamping, playhead boundary enforcement, chronological sorting, and trim-relative `WEBVTT` export. |
| **Clip Vault Store** | `src/vault.ts` | Dual memory + `IndexedDB` repository separating lightweight clip metadata queries from binary video `Blob` retrieval. |
| **Studio UI Controller** | `src/main.ts`, `public/*` | 30 fps compositor loop, hardware stream lifecycle & track cleanup, pause-compensated recording timer, and review player. |

---

## Design Decisions & Trade-offs

1. **Canvas 2D Compositing Before `MediaRecorder` vs. Dual Separate Video Tracks**
   - *Decision:* Composite the screen capture and circular webcam PiP onto an `HTMLCanvasElement` in real time and record `canvas.captureStream(30)`.
   - *Trade-off:* Produces a single standard `.webm` video file where the speaker bubble position changes dynamically mid-recording and plays natively in every video player, Slack preview, or browser without a custom dual-video layout wrapper.
2. **Metadata/Blob Split Across Two IndexedDB Object Stores**
   - *Decision:* Store `VideoClipMetadata` JSON objects in `meta` and raw binary `Blob` instances in `blobs` keyed by `clipId`.
   - *Trade-off:* Hydrating the sidebar clip library (`hydrateFromIndexedDb`) reads only small JSON metadata records in $O(N)$, deferring multi-megabyte `Blob` reads and `URL.createObjectURL` allocation strictly to the single active review clip.
3. **Non-Destructive Trim Metadata + Trim-Shifted WebVTT vs. In-Browser WASM Transcoding**
   - *Decision:* Persist `[inSec, outSec]` boundaries and clamp `HTMLVideoElement.currentTime` on `timeupdate`, shifting exported WebVTT chapter timestamps by `-trim.inSec`.
   - *Trade-off:* Applies trim edits instantaneously (`0 ms`) with zero generational quality loss and zero 30 MB `ffmpeg.wasm` download overhead.

---

## Time & Space Complexity

| Operation | Time Complexity | Space Complexity | Notes |
| :--- | :---: | :---: | :--- |
| Compositor Frame Draw | $O(1)$ GPU blit | $O(W \cdot H)$ | Single $960 	imes 540$ frame buffer; constant 2 `drawImage` blits. |
| Trim Window Clamping | $O(1)$ | $O(1)$ | Enforces `outSec - inSec >= 0.5s` invariant. |
| Chapter / Comment Insert | $O(K \log K)$ | $O(K)$ | Maintains sorted timeline markers ($K$ annotations per clip). |
| WebVTT Chapter Export | $O(C)$ | $O(C)$ | Filters & shifts $C$ active chapters inside `[inSec, outSec)`. |

---

## Edge Cases Handled

- **Hardware Stream Track Leaks on Stop or Permission Denial:** `cleanupHardwareStreams()` explicitly invokes `track.stop()` on every captured display and webcam `MediaStreamTrack` on recording completion or partial permission cancellation so OS camera/screen-share indicator LEDs turn off immediately.
- **Facial Distortion on 16:9 Webcams Inside Circular PiP:** `computeCoverSourceCrop` extracts the centered $720 	imes 720$ square from a $1280 	imes 720$ sensor feed before circular clipping instead of squashing horizontal aspect ratio.
- **Pause Duration Drift in Clip Length:** Subtracting accumulated paused intervals (`pausedAccumMs`) from `performance.now() - recordStartPerf` keeps recorded clip duration accurate even when a presenter pauses for several minutes mid-demo, working around WebM container `Infinity` duration headers emitted by Chromium `MediaRecorder`.
- **ObjectURL Memory Leaks Across Clip Switching:** Previous `blob:` URLs are explicitly released via `URL.revokeObjectURL` whenever the user switches active clips.

---

## Usage & Verification Commands

```bash
# Install dependencies
bun install

# Typecheck & lint strict TypeScript
make lint

# Run unit & timeline/compositor test suite
make test

# Build production static bundle into ./dist
make build

# Preview studio locally
make serve
```

---

## Key Engineering Learnings

- **Chromium `MediaRecorder` WebM Duration Quirk:** Streamed WebM blobs produced by browser `MediaRecorder` lack a seekable `Duration` element in their initial EBML header (`video.duration === Infinity` on initial load); tracking exact pause-compensated wall duration at record time provides reliable timeline scrubbing bounds immediately.
- **Built-In Synthetic Stream Mode Unlocks Frictionless Testing:** Offering a procedural animated canvas source alongside `getDisplayMedia` lets users and automated reviewers test recording, PiP corner switching, trimming, and WebVTT export in headless or permission-restricted environments.

---

## License

MIT License © 2026 Jinto Josan / jmjlabs
