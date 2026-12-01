import { request, type HttpConfig } from "./http.js";
import type { components } from "./generated/schema.js";

/** A typed group of media (a CI run, a generation set, an album). */
export type Collection = components["schemas"]["Collection"];
/** One member of a collection; `kind` is `image`, `document`, `video` or `audio`. */
export type CollectionAsset = components["schemas"]["CollectionAsset"];
/** A collection with every member in `assets` (`images` is the images-and-PDFs subset). */
export type CollectionDetail = Collection & {
  assets: CollectionAsset[];
  images: CollectionAsset[];
};
export type CollectionListMeta = components["schemas"]["PageMeta"];

export interface CollectionListParams {
  /** Exact collection type, e.g. `ci_build`. */
  type?: string;
  /** Exact collection name, e.g. a CI run id. */
  name?: string;
  page?: number;
  /** 1–100, default 20. */
  perPage?: number;
  signal?: AbortSignal;
}

export interface CreateCollectionInput {
  /** Collection type (max 32 chars); closing a `ci_build` collection deletes its media. */
  type: string;
  /** Idempotency key within the type (e.g. a CI run id). Omit to always create a new one. */
  name?: string;
  /** Members must use the same visibility. */
  visibility?: "public" | "private";
  /** Seconds until the collection expires (60–2592000). Omit for no expiry. */
  expiresIn?: number;
  metadata?: Record<string, unknown>;
  signal?: AbortSignal;
}

export class CollectionsResource {
  constructor(private readonly cfg: HttpConfig) {}

  /** One page of the project's collections, newest first, filtered by exact `type`/`name`. */
  async list(params: CollectionListParams = {}): Promise<{ data: Collection[]; meta: CollectionListMeta }> {
    const res = await request<{ data?: Collection[]; meta?: CollectionListMeta }>(this.cfg, {
      method: "GET",
      path: "/v1/collections",
      query: { type: params.type, name: params.name, page: params.page, per_page: params.perPage },
      signal: params.signal,
    });
    return {
      data: res.data ?? [],
      meta: res.meta ?? { page: params.page ?? 1, per_page: params.perPage ?? 0, total: 0 },
    };
  }

  /** Iterate every collection across pages. */
  async *listAll(params: Omit<CollectionListParams, "page"> = {}): AsyncGenerator<Collection> {
    for (let page = 1; ; page++) {
      const { data, meta } = await this.list({ ...params, page });
      yield* data;
      const perPage = meta.per_page || data.length;
      if (data.length === 0 || page * perPage >= meta.total) return;
    }
  }

  /**
   * Create a collection, or return the existing one with the same `type` and `name`, so
   * re-running a CI job reuses it (and overwrites its `visibility`, `metadata` and expiry).
   * Upload into it with `collectionId` (videos, audio, `media.save`) or `images.uploadBatch`.
   */
  async create(input: CreateCollectionInput): Promise<Collection> {
    const res = await request<{ data: Collection }>(this.cfg, {
      method: "POST",
      path: "/v1/collections",
      json: {
        type: input.type,
        name: input.name,
        visibility: input.visibility,
        expires_in: input.expiresIn,
        metadata: input.metadata,
      },
      signal: input.signal,
    });
    return res.data;
  }

  /** A collection with every member. Member URLs are unsigned: sign private ones per type. */
  async get(id: string, opts: { signal?: AbortSignal } = {}): Promise<CollectionDetail> {
    const res = await request<{ data: CollectionDetail }>(this.cfg, {
      method: "GET",
      path: `/v1/collections/${encodeURIComponent(id)}`,
      signal: opts.signal,
    });
    return res.data;
  }

  /**
   * Mark a collection closed. For `ci_build` collections every member is expired now and
   * removed by the hourly sweep; for other types it is only a marker.
   */
  async close(id: string, opts: { signal?: AbortSignal } = {}): Promise<Collection> {
    const res = await request<{ data: Collection }>(this.cfg, {
      method: "POST",
      path: `/v1/collections/${encodeURIComponent(id)}/close`,
      signal: opts.signal,
    });
    return res.data;
  }
}
