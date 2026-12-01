import { request, type HttpConfig } from "./http.js";
import type { Audio } from "./audio.js";
import type { Image } from "./client.js";
import type { Video } from "./videos.js";

/** What `media.save` returns: check `kind` (`image`, `document`, `video` or `audio`). */
export type MediaAsset = Image | Video | Audio;

export interface SaveMediaOptions {
  /** Defaults to the URL's last path segment, or a generic name for `data`. */
  filename?: string;
  visibility?: "public" | "private";
  /** Lifetime in seconds of returned private URLs (60–2592000). */
  signExpiresIn?: number;
  /** Delete the asset after this many seconds (60–2592000). Omit to keep it. */
  expiresIn?: number;
  folder?: string;
  /** Video and audio: an existing collection with the same visibility. */
  collectionId?: string;
  metadata?: Record<string, unknown>;
  /** Images: generate an AI description in the background. */
  describe?: boolean;
  /** Images: reuse an existing image with identical bytes. Not with `idempotencyKey`. */
  dedupe?: boolean;
  /** Video: also create a social-ready copy. */
  socialReady?: boolean;
  /** Audio: start transcription once stored. */
  transcribe?: boolean;
  /** MP4 video: make the stored file play everywhere. */
  normalize?: boolean;
  /** Retry safety: a repeat returns the first request's asset (`replayed: true`). */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface SaveMediaUrlInput extends SaveMediaOptions {
  /** Public https URL of the file (for example an AI provider's expiring output link). */
  url: string;
}

export interface SaveMediaDataInput extends SaveMediaOptions {
  /** The file as base64 or a base64 `data:` URL, up to 10 MB decoded. */
  data: string;
}

export class MediaResource {
  constructor(private readonly cfg: HttpConfig) {}

  /**
   * Save an image, PDF, video or audio file from a `url` or base64 `data` without choosing the
   * endpoint: PixelVault detects the type from the file's bytes and stores it as
   * `images.upload`, `videos.upload` or `audio.upload` would. Use it to keep an AI provider's
   * output link before it expires. Type-specific options apply only to their type. Needs a
   * secret API key.
   */
  async save(input: SaveMediaUrlInput | SaveMediaDataInput): Promise<MediaAsset> {
    const hasUrl = "url" in input && input.url !== undefined;
    const hasData = "data" in input && input.data !== undefined;
    if (hasUrl === hasData) {
      throw new TypeError("media.save needs exactly one of url or data.");
    }
    const res = await request<{ data: MediaAsset }>(this.cfg, {
      method: "POST",
      path: "/v1/media",
      json: {
        url: hasUrl ? (input as SaveMediaUrlInput).url : undefined,
        data: hasData ? (input as SaveMediaDataInput).data : undefined,
        filename: input.filename,
        visibility: input.visibility,
        sign_expires_in: input.signExpiresIn,
        expires_in: input.expiresIn,
        folder: input.folder,
        collection_id: input.collectionId,
        metadata: input.metadata,
        describe: input.describe,
        dedupe: input.dedupe,
        social_ready: input.socialReady,
        transcribe: input.transcribe,
        normalize: input.normalize,
      },
      headers: input.idempotencyKey ? { "Idempotency-Key": input.idempotencyKey } : undefined,
      signal: input.signal,
    });
    return res.data;
  }
}
