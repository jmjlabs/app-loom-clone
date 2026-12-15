import {
  computeContainRect,
  computeCoverSourceCrop,
  computePipBubbleRect,
  negotiateRecorderMimeType,
} from "./compositor";
import {
  constrainPlayheadToTrim,
  effectiveTrimDuration,
  exportChaptersToWebVtt,
  formatTimestampMmSs,
} from "./timeline";
import type { CaptureSourceMode, PipCorner, RecorderState } from "./types";
import { ClipLibraryStore } from "./vault";

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById("compositor-canvas") as HTMLCanvasElement | null;
  const statusEl = document.getElementById("rec-status");
  const sourceSelect = document.getElementById("source-mode") as HTMLSelectElement | null;
  const cornerSelect = document.getElementById("pip-corner") as HTMLSelectElement | null;
  const startBtn = document.getElementById("start-rec-btn") as HTMLButtonElement | null;
  const pauseBtn = document.getElementById("pause-rec-btn") as HTMLButtonElement | null;
  const stopBtn = document.getElementById("stop-rec-btn") as HTMLButtonElement | null;
  const clipsList = document.getElementById("clips-list");

  const reviewPanel = document.getElementById("review-panel");
  const reviewTitle = document.getElementById("review-title");
  const reviewVideo = document.getElementById("review-video") as HTMLVideoElement | null;
  const speedSelect = document.getElementById("speed-select") as HTMLSelectElement | null;
  const dlWebmBtn = document.getElementById("dl-webm-btn");
  const dlVttBtn = document.getElementById("dl-vtt-btn");

  const trimInInput = document.getElementById("trim-in") as HTMLInputElement | null;
  const trimOutInput = document.getElementById("trim-out") as HTMLInputElement | null;
  const applyTrimBtn = document.getElementById("apply-trim-btn");
  const chapterForm = document.getElementById("chapter-form") as HTMLFormElement | null;
  const chapterTitleInput = document.getElementById("chapter-title") as HTMLInputElement | null;
  const chaptersList = document.getElementById("chapters-list");
  const commentForm = document.getElementById("comment-form") as HTMLFormElement | null;
  const reactionPick = document.getElementById("reaction-pick") as HTMLSelectElement | null;
  const commentBodyInput = document.getElementById("comment-body") as HTMLInputElement | null;
  const commentsList = document.getElementById("comments-list");

  if (!canvas) throw new Error("Missing #compositor-canvas");
  const ctx = canvas.getContext("2d")!;

  const library = new ClipLibraryStore(true);
  await library.hydrateFromIndexedDb();

  let recState: RecorderState = "IDLE";
  let recorder: MediaRecorder | null = null;
  let recordedChunks: BlobPart[] = [];
  let activeStreams: MediaStream[] = [];
  let screenVideoEl: HTMLVideoElement | null = null;
  let camVideoEl: HTMLVideoElement | null = null;

  let recordStartPerf = 0;
  let pausedAccumMs = 0;
  let pauseBeganPerf = 0;
  let selectedClipId: string | null = null;
  let activeObjectUrl: string | null = null;

  const getElapsedRecSec = (): number => {
    if (recState === "IDLE") return 0;
    const ref = recState === "PAUSED" ? pauseBeganPerf : performance.now();
    return Math.max(0, (ref - recordStartPerf - pausedAccumMs) / 1000);
  };

  // Real-time 30fps compositor loop (renders either live screen+webcam streams or synthetic telemetry canvas)
  const renderStageFrame = (now: number): void => {
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = "#111312";
    ctx.fillRect(0, 0, w, h);

    const mode = (sourceSelect?.value ?? "synthetic_demo") as CaptureSourceMode;
    const corner = (cornerSelect?.value ?? "bottom-left") as PipCorner;

    if (screenVideoEl && screenVideoEl.readyState >= 2) {
      const dst = computeContainRect(
        screenVideoEl.videoWidth,
        screenVideoEl.videoHeight,
        w,
        h
      );
      ctx.drawImage(screenVideoEl, dst.x, dst.y, dst.width, dst.height);
    } else if (mode === "cam_only" && camVideoEl && camVideoEl.readyState >= 2) {
      const dst = computeContainRect(camVideoEl.videoWidth, camVideoEl.videoHeight, w, h);
      ctx.drawImage(camVideoEl, dst.x, dst.y, dst.width, dst.height);
    } else {
      // Synthetic animated architecture walkthrough feed so GitHub Pages visitors can record immediately
      ctx.strokeStyle = "#242927";
      ctx.lineWidth = 1;
      for (let gx = 40; gx < w; gx += 48) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 40; gy < h; gy += 48) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      const phase = now * 0.002;
      ctx.fillStyle = "#FAF9F6";
      ctx.font = '700 24px ui-monospace, "SFMono-Regular", Menlo, monospace';
      ctx.fillText("ASYNC ARCHITECTURE WALKTHROUGH STREAM", 52, 74);

      ctx.fillStyle = "#56C29C";
      ctx.font = '500 15px ui-monospace, "SFMono-Regular", Menlo, monospace';
      ctx.fillText(
        `Compositor Tick: ${(now / 1000).toFixed(2)}s  |  State: ${recState}`,
        52,
        106
      );

      // Animated waveform bars
      for (let i = 0; i < 24; i++) {
        const barH = 35 + Math.abs(Math.sin(phase + i * 0.35)) * 130;
        ctx.fillStyle = i % 3 === 0 ? "#56C29C" : "#1B634B";
        ctx.fillRect(52 + i * 32, 320 - barH, 22, barH);
      }
    }

    // Picture-in-Picture circular speaker bubble
    const showPip =
      (mode === "screen_cam" && camVideoEl && camVideoEl.readyState >= 2) ||
      mode === "synthetic_demo";

    if (showPip) {
      const pip = computePipBubbleRect(w, h, {
        corner,
        shape: "circle",
        sizeRatio: 0.25,
        marginPx: 24,
      });
      const cx = pip.x + pip.width / 2;
      const cy = pip.y + pip.height / 2;
      const radius = pip.width / 2;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      if (camVideoEl && camVideoEl.readyState >= 2) {
        const crop = computeCoverSourceCrop(
          camVideoEl.videoWidth,
          camVideoEl.videoHeight,
          1.0
        );
        ctx.drawImage(
          camVideoEl,
          crop.x,
          crop.y,
          crop.width,
          crop.height,
          pip.x,
          pip.y,
          pip.width,
          pip.height
        );
      } else {
        ctx.fillStyle = "#1B634B";
        ctx.fillRect(pip.x, pip.y, pip.width, pip.height);
        ctx.fillStyle = "#FAF9F6";
        ctx.font = '700 16px ui-monospace, "SFMono-Regular", Menlo, monospace';
        ctx.textAlign = "center";
        ctx.fillText("SPEAKER", cx, cy - 2);
        ctx.font = '400 12px ui-monospace, "SFMono-Regular", Menlo, monospace';
        ctx.fillText("PiP Feed", cx, cy + 16);
        ctx.textAlign = "left";
      }
      ctx.restore();

      ctx.strokeStyle = "#56C29C";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (statusEl) {
      statusEl.textContent = `${recState} · ${formatTimestampMmSs(getElapsedRecSec())}`;
      statusEl.classList.toggle("recording", recState === "RECORDING");
    }

    requestAnimationFrame(renderStageFrame);
  };

  requestAnimationFrame(renderStageFrame);

  const cleanupHardwareStreams = (): void => {
    for (const s of activeStreams) {
      s.getTracks().forEach((t) => t.stop());
    }
    activeStreams = [];
    screenVideoEl = null;
    camVideoEl = null;
  };

  const attachVideoSource = async (stream: MediaStream): Promise<HTMLVideoElement> => {
    const v = document.createElement("video");
    v.srcObject = stream;
    v.muted = true;
    v.playsInline = true;
    await v.play();
    return v;
  };

  startBtn?.addEventListener("click", async () => {
    if (recState !== "IDLE") return;
    cleanupHardwareStreams();

    const mode = (sourceSelect?.value ?? "synthetic_demo") as CaptureSourceMode;
    const audioTracks: MediaStreamTrack[] = [];

    try {
      if (mode === "screen_cam" || mode === "screen_only") {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        activeStreams.push(displayStream);
        screenVideoEl = await attachVideoSource(displayStream);
        audioTracks.push(...displayStream.getAudioTracks());
      }

      if (mode === "screen_cam" || mode === "cam_only") {
        const userStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: true,
        });
        activeStreams.push(userStream);
        camVideoEl = await attachVideoSource(userStream);
        audioTracks.push(...userStream.getAudioTracks());
      }
    } catch {
      cleanupHardwareStreams();
      return;
    }

    const canvasStream = canvas.captureStream(30);
    for (const track of audioTracks.slice(0, 1)) {
      canvasStream.addTrack(track);
    }

    const mime = negotiateRecorderMimeType((m) =>
      typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
        ? MediaRecorder.isTypeSupported(m)
        : false
    );

    recordedChunks = [];
    recorder = mime
      ? new MediaRecorder(canvasStream, { mimeType: mime })
      : new MediaRecorder(canvasStream);

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        recordedChunks.push(ev.data);
      }
    };

    recorder.onstop = async () => {
      const dur = Math.max(0.8, getElapsedRecSec());
      const finalMime = recorder?.mimeType || mime || "video/webm";
      const blob = new Blob(recordedChunks, { type: finalMime });
      recState = "IDLE";
      cleanupHardwareStreams();

      if (startBtn) startBtn.disabled = false;
      if (pauseBtn) {
        pauseBtn.disabled = true;
        pauseBtn.textContent = "Pause";
      }
      if (stopBtn) stopBtn.disabled = true;

      const saved = await library.saveClip({
        title: `Walkthrough (${mode.replace("_", " ")})`,
        mimeType: finalMime,
        durationSec: dur,
        blob,
      });
      await openClipForReview(saved.id);
      renderClipList();
    };

    recordStartPerf = performance.now();
    pausedAccumMs = 0;
    recState = "RECORDING";
    recorder.start(250);

    startBtn.disabled = true;
    if (pauseBtn) pauseBtn.disabled = false;
    if (stopBtn) stopBtn.disabled = false;
  });

  pauseBtn?.addEventListener("click", () => {
    if (!recorder) return;
    if (recState === "RECORDING") {
      recorder.pause();
      pauseBeganPerf = performance.now();
      recState = "PAUSED";
      pauseBtn.textContent = "Resume";
    } else if (recState === "PAUSED") {
      recorder.resume();
      pausedAccumMs += performance.now() - pauseBeganPerf;
      recState = "RECORDING";
      pauseBtn.textContent = "Pause";
    }
  });

  stopBtn?.addEventListener("click", () => {
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    }
  });

  const renderClipList = (): void => {
    if (!clipsList) return;
    const clips = library.listClips();
    clipsList.innerHTML =
      clips.length === 0
        ? `<p style="font-family:var(--mono);font-size:0.75rem;color:var(--muted)">No clips recorded yet. Click "Start Recording" to capture a synthetic or live walkthrough.</p>`
        : clips
            .map((c) => {
              const effDur = effectiveTrimDuration(c.trim);
              const kb = Math.max(1, Math.round(c.sizeBytes / 1024));
              return `<div class="clip-item ${c.id === selectedClipId ? "active" : ""}">
                <div style="cursor:pointer;flex:1" data-open-clip="${c.id}">
                  <strong>${c.title.replace(/</g, "&lt;")}</strong>
                  <div style="color:var(--muted)">${formatTimestampMmSs(effDur)} &middot; ${kb} KB &middot; ${c.comments.length} notes</div>
                </div>
                <button type="button" class="btn-outline" data-del-clip="${c.id}">&times;</button>
              </div>`;
            })
            .join("");
  };

  const renderAnnotations = (): void => {
    if (!selectedClipId) return;
    const meta = library.getMeta(selectedClipId);
    if (!meta) return;

    if (reviewTitle) {
      reviewTitle.textContent = `${meta.title} [Active Window: ${meta.trim.inSec}s – ${meta.trim.outSec}s]`;
    }
    if (trimInInput) trimInInput.value = String(meta.trim.inSec);
    if (trimOutInput) trimOutInput.value = String(meta.trim.outSec);

    if (chaptersList) {
      chaptersList.innerHTML = meta.chapters
        .map(
          (ch) =>
            `<div class="mini-row" data-seek="${ch.timestampSec}"><strong>${formatTimestampMmSs(ch.timestampSec)}</strong> — ${ch.title.replace(/</g, "&lt;")}</div>`
        )
        .join("");
    }

    if (commentsList) {
      commentsList.innerHTML =
        meta.comments.length === 0
          ? `<span style="color:var(--muted)">No viewer reactions yet.</span>`
          : meta.comments
              .map(
                (cm) =>
                  `<div class="mini-row" data-seek="${cm.timestampSec}">${cm.reaction} <strong>${formatTimestampMmSs(cm.timestampSec)}</strong>: ${cm.body.replace(/</g, "&lt;")}</div>`
              )
              .join("");
    }
  };

  const openClipForReview = async (id: string): Promise<void> => {
    const meta = library.getMeta(id);
    const blob = await library.getClipBlob(id);
    if (!meta || !blob || !reviewPanel || !reviewVideo) return;

    selectedClipId = id;
    reviewPanel.style.display = "block";

    if (activeObjectUrl) URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = URL.createObjectURL(blob);
    reviewVideo.src = activeObjectUrl;
    reviewVideo.currentTime = meta.trim.inSec;
    reviewVideo.playbackRate = Number(speedSelect?.value ?? "1");

    renderAnnotations();
    renderClipList();
  };

  reviewVideo?.addEventListener("timeupdate", () => {
    if (!selectedClipId) return;
    const meta = library.getMeta(selectedClipId);
    if (!meta) return;
    const bounded = constrainPlayheadToTrim(reviewVideo.currentTime, meta.trim);
    if (bounded.reachedEnd) {
      reviewVideo.pause();
      reviewVideo.currentTime = meta.trim.inSec;
    } else if (bounded.clampedSec !== reviewVideo.currentTime) {
      reviewVideo.currentTime = bounded.clampedSec;
    }
  });

  speedSelect?.addEventListener("change", () => {
    if (reviewVideo) reviewVideo.playbackRate = Number(speedSelect.value);
  });

  applyTrimBtn?.addEventListener("click", async () => {
    if (!selectedClipId || !trimInInput || !trimOutInput) return;
    const updated = await library.updateTrim(selectedClipId, {
      inSec: Number(trimInInput.value),
      outSec: Number(trimOutInput.value),
    });
    if (reviewVideo) reviewVideo.currentTime = updated.trim.inSec;
    renderAnnotations();
    renderClipList();
  });

  chapterForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedClipId || !reviewVideo || !chapterTitleInput) return;
    await library.addChapter(selectedClipId, reviewVideo.currentTime, chapterTitleInput.value);
    chapterForm.reset();
    renderAnnotations();
  });

  commentForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedClipId || !reviewVideo || !commentBodyInput) return;
    await library.addComment(selectedClipId, {
      timestampSec: reviewVideo.currentTime,
      author: "Reviewer",
      body: commentBodyInput.value,
      reaction: reactionPick?.value ?? "👍",
    });
    commentForm.reset();
    renderAnnotations();
    renderClipList();
  });

  const handleSeekClick = (e: Event): void => {
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-seek]");
    if (!row || !row.dataset.seek || !reviewVideo) return;
    reviewVideo.currentTime = Number(row.dataset.seek);
  };
  chaptersList?.addEventListener("click", handleSeekClick);
  commentsList?.addEventListener("click", handleSeekClick);

  clipsList?.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const del = target.closest<HTMLButtonElement>("[data-del-clip]");
    if (del?.dataset.delClip) {
      await library.deleteClip(del.dataset.delClip);
      if (selectedClipId === del.dataset.delClip) {
        selectedClipId = null;
        if (reviewPanel) reviewPanel.style.display = "none";
      }
      renderClipList();
      return;
    }
    const open = target.closest<HTMLElement>("[data-open-clip]");
    if (open?.dataset.openClip) {
      await openClipForReview(open.dataset.openClip);
    }
  });

  dlWebmBtn?.addEventListener("click", async () => {
    if (!selectedClipId) return;
    const blob = await library.getClipBlob(selectedClipId);
    const meta = library.getMeta(selectedClipId);
    if (!blob || !meta) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${meta.id}.webm`;
    a.click();
  });

  dlVttBtn?.addEventListener("click", () => {
    if (!selectedClipId) return;
    const meta = library.getMeta(selectedClipId);
    if (!meta) return;
    const vtt = exportChaptersToWebVtt(meta.chapters, meta.trim);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
    a.download = `${meta.id}-chapters.vtt`;
    a.click();
  });

  renderClipList();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  void bootstrap();
}
