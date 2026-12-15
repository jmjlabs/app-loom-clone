import { clampTrimWindow, sortChapters, sortComments } from "./timeline";
import type { ChapterMarker, TimedComment, TrimWindow, VideoClipMetadata } from "./types";

const DB_NAME = "jmjlabs_app_loom_vault_v1";

/**
 * In-memory & IndexedDB dual repository storing recorded WebM binary blobs
 * alongside non-destructive trim windows, chapters, and viewer time-coded reactions.
 */
export class ClipLibraryStore {
  private readonly metaMap = new Map<string, VideoClipMetadata>();
  private readonly blobMap = new Map<string, Blob>();
  private idbPromise: Promise<IDBDatabase> | null = null;

  constructor(enableIndexedDb = false) {
    if (enableIndexedDb && typeof indexedDB !== "undefined") {
      this.idbPromise = this.openIdb();
    }
  }

  private openIdb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("blobs")) {
          db.createObjectStore("blobs");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  public async hydrateFromIndexedDb(): Promise<void> {
    if (!this.idbPromise) return;
    const db = await this.idbPromise;
    const metas = await new Promise<VideoClipMetadata[]>((resolve, reject) => {
      const tx = db.transaction("meta", "readonly");
      const req = tx.objectStore("meta").getAll();
      req.onsuccess = () => resolve((req.result as VideoClipMetadata[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    for (const m of metas) {
      this.metaMap.set(m.id, m);
    }
  }

  public async saveClip(
    input: {
      title: string;
      mimeType: string;
      durationSec: number;
      blob: Blob;
    },
    nowMs = Date.now()
  ): Promise<VideoClipMetadata> {
    const id = `clip_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const safeDur = Math.max(0.5, Number(input.durationSec.toFixed(3)));
    const meta: VideoClipMetadata = {
      id,
      title: input.title.trim() || `Recording ${new Date(nowMs).toISOString().slice(0, 16)}`,
      mimeType: input.mimeType || "video/webm",
      durationSec: safeDur,
      sizeBytes: input.blob.size,
      trim: { inSec: 0, outSec: safeDur },
      chapters: [{ id: "ch_0", timestampSec: 0, title: "Introduction" }],
      comments: [],
      createdAt: nowMs,
    };

    this.metaMap.set(id, structuredClone(meta));
    this.blobMap.set(id, input.blob);

    if (this.idbPromise) {
      const db = await this.idbPromise;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(["meta", "blobs"], "readwrite");
        tx.objectStore("meta").put(meta);
        tx.objectStore("blobs").put(input.blob, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    return structuredClone(meta);
  }

  public async updateTrim(id: string, candidate: TrimWindow): Promise<VideoClipMetadata> {
    const meta = this.requireMeta(id);
    meta.trim = clampTrimWindow(candidate, meta.durationSec);
    await this.persistMeta(meta);
    return structuredClone(meta);
  }

  public async addChapter(id: string, timestampSec: number, title: string): Promise<VideoClipMetadata> {
    const meta = this.requireMeta(id);
    const clampedTs = Math.max(0, Math.min(meta.durationSec, Number(timestampSec.toFixed(2))));
    const chapter: ChapterMarker = {
      id: `ch_${Math.random().toString(36).slice(2, 8)}`,
      timestampSec: clampedTs,
      title: title.trim() || "Chapter",
    };
    meta.chapters = sortChapters([...meta.chapters, chapter]);
    await this.persistMeta(meta);
    return structuredClone(meta);
  }

  public async addComment(
    id: string,
    input: { timestampSec: number; author: string; body: string; reaction?: string },
    nowMs = Date.now()
  ): Promise<VideoClipMetadata> {
    const meta = this.requireMeta(id);
    const comment: TimedComment = {
      id: `cmt_${Math.random().toString(36).slice(2, 8)}`,
      timestampSec: Math.max(0, Math.min(meta.durationSec, Number(input.timestampSec.toFixed(2)))),
      author: input.author.trim() || "Viewer",
      body: input.body.trim(),
      reaction: input.reaction ?? "👍",
      createdAt: nowMs,
    };
    meta.comments = sortComments([...meta.comments, comment]);
    await this.persistMeta(meta);
    return structuredClone(meta);
  }

  public async deleteClip(id: string): Promise<boolean> {
    const existed = this.metaMap.delete(id);
    this.blobMap.delete(id);

    if (this.idbPromise) {
      const db = await this.idbPromise;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(["meta", "blobs"], "readwrite");
        tx.objectStore("meta").delete(id);
        tx.objectStore("blobs").delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    return existed;
  }

  public async getClipBlob(id: string): Promise<Blob | null> {
    const cached = this.blobMap.get(id);
    if (cached) return cached;
    if (!this.idbPromise) return null;

    const db = await this.idbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction("blobs", "readonly");
      const req = tx.objectStore("blobs").get(id);
      req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  public listClips(): VideoClipMetadata[] {
    return Array.from(this.metaMap.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((m) => structuredClone(m));
  }

  public getMeta(id: string): VideoClipMetadata | null {
    const m = this.metaMap.get(id);
    return m ? structuredClone(m) : null;
  }

  private requireMeta(id: string): VideoClipMetadata {
    const m = this.metaMap.get(id);
    if (!m) throw new Error(`Clip '${id}' not found`);
    return m;
  }

  private async persistMeta(meta: VideoClipMetadata): Promise<void> {
    if (!this.idbPromise) return;
    const db = await this.idbPromise;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("meta", "readwrite");
      tx.objectStore("meta").put(structuredClone(meta));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
