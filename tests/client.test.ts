import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PixelVault, PixelVaultError, VERSION } from "../src/index.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const IMG = { id: "img_1", url: "https://img.pixelvault.dev/p/i.png", filename: "a.png" };

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function client(fetchImpl: typeof fetch, extra = {}) {
  return new PixelVault({ apiKey: "pv_live_test", fetch: fetchImpl, ...extra });
}

describe("version", () => {
  it("matches package.json", () => {
    expect(VERSION).toBe(pkg.version);
  });
});

describe("images.upload", () => {
  it("sends multipart with auth and client headers", async () => {
    const f = vi.fn(async () => json({ data: IMG }, 201));
    const img = await client(f as unknown as typeof fetch).images.upload({
      file: new Uint8Array([1, 2, 3]),
      filename: "a.png",
      contentType: "image/png",
      expiresIn: 3600,
      visibility: "private",
    });
    expect(img.id).toBe("img_1");
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://api.pixelvault.dev/v1/images");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer pv_live_test");
    expect(headers["X-PixelVault-Client"]).toBe(`sdk-js/${VERSION}`);
    const form = init.body as FormData;
    expect((form.get("file") as File).name).toBe("a.png");
    expect(form.get("expires_in")).toBe("3600");
    expect(form.get("visibility")).toBe("private");
  });

  it("imports by url as JSON with snake_case fields", async () => {
    const f = vi.fn(async () => json({ data: IMG }, 201));
    await client(f as unknown as typeof fetch).images.upload({
      url: "https://example.com/x.png",
      expiresIn: 60,
      signExpiresIn: 120,
    });
    const init = (f.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(JSON.parse(init.body as string)).toMatchObject({
      url: "https://example.com/x.png",
      expires_in: 60,
      sign_expires_in: 120,
    });
  });

  it("omits Authorization when no key is configured (anonymous upload)", async () => {
    const f = vi.fn(async () => json({ data: IMG }, 201));
    const pv = new PixelVault({ fetch: f as unknown as typeof fetch, apiKey: "" });
    await pv.images.upload({ file: new Blob(["x"], { type: "image/png" }) });
    const init = (f.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect((init.headers as Record<string, string>)["Authorization"]).toBeUndefined();
  });

  it("returns the one-time delete_token of an anonymous upload", async () => {
    const anon = { id: "anon_abc123def456", temporary: true, expires_in: 2592000, delete_token: "pv_del_x" };
    const f = vi.fn(async () => json({ data: anon }, 201));
    const pv = new PixelVault({ fetch: f as unknown as typeof fetch, apiKey: "" });
    const img = await pv.images.upload({ file: new Blob(["x"], { type: "image/png" }) });
    expect(img.delete_token).toBe("pv_del_x");
  });

  it("does not retry a 5xx on upload (no duplicate images)", async () => {
    const f = vi.fn(async () => json({ error: { code: "internal", message: "boom" } }, 500));
    await expect(
      client(f as unknown as typeof fetch).images.upload({ file: new Uint8Array([1]) })
    ).rejects.toMatchObject({ status: 500, code: "internal" });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("images.delete", () => {
  it("sends the API key by default", async () => {
    const f = vi.fn(async () => json({ success: true }));
    await client(f as unknown as typeof fetch).images.delete("img_1");
    const init = (f.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer pv_live_test");
  });

  it("sends deleteToken instead of the API key", async () => {
    const f = vi.fn(async () => json({ success: true }));
    await client(f as unknown as typeof fetch).images.delete("anon_abc123def456", { deleteToken: "pv_del_x" });
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(init.method).toBe("DELETE");
    expect(url.pathname).toBe("/v1/images/anon_abc123def456");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer pv_del_x");
  });

  it("deletes with deleteToken when no API key is configured", async () => {
    const f = vi.fn(async () => json({ success: true }));
    const pv = new PixelVault({ fetch: f as unknown as typeof fetch, apiKey: "" });
    await expect(pv.images.delete("anon_abc123def456", { deleteToken: "pv_del_x" })).resolves.toBeUndefined();
    const init = (f.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer pv_del_x");
  });
});

describe("errors and retries", () => {
  it("maps API errors to PixelVaultError", async () => {
    const f = vi.fn(async () =>
      json({ error: { code: "upload_limit_reached", message: "Upgrade at pixelvault.dev/pricing" } }, 429, {
        "Retry-After": "3600",
      })
    );
    const err = await client(f as unknown as typeof fetch).usage.get().catch((e) => e);
    expect(err).toBeInstanceOf(PixelVaultError);
    expect(err).toMatchObject({ status: 429, code: "upload_limit_reached", retryAfter: 3600 });
    // Retry-After of an hour is not worth waiting on, so it fails fast.
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("retries 429 with a short Retry-After and succeeds", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { code: "rate_limited", message: "slow" } }, 429, { "Retry-After": "0" }))
      .mockResolvedValueOnce(json({ data: { plan: "free" } }));
    const u = await client(f as unknown as typeof fetch).usage.get();
    expect(u.plan).toBe("free");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("retries GET on 5xx", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { code: "x", message: "y" } }, 503))
      .mockResolvedValueOnce(json({ data: IMG }));
    const img = await client(f as unknown as typeof fetch, { maxRetries: 1 }).images.get("img_1");
    expect(img.id).toBe("img_1");
  });

  it("wraps network failures", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(
      client(f as unknown as typeof fetch, { maxRetries: 0 }).images.delete("img_1")
    ).rejects.toMatchObject({ status: 0, code: "network_error" });
  });
});

describe("images.list / listAll", () => {
  it("passes paging params", async () => {
    const f = vi.fn(async () => json({ data: [IMG], meta: { total: 1, page: 2, per_page: 5 } }));
    const r = await client(f as unknown as typeof fetch).images.list({ page: 2, perPage: 5 });
    expect(r.meta.total).toBe(1);
    const url = (f.mock.calls[0] as unknown as [URL])[0];
    expect(url.search).toBe("?page=2&per_page=5");
  });

  it("walks every page", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: [{ ...IMG, id: "a" }, { ...IMG, id: "b" }], meta: { total: 3, page: 1, per_page: 2 } }))
      .mockResolvedValueOnce(json({ data: [{ ...IMG, id: "c" }], meta: { total: 3, page: 2, per_page: 2 } }));
    const ids: string[] = [];
    for await (const i of client(f as unknown as typeof fetch).images.listAll({ perPage: 2 })) ids.push(i.id!);
    expect(ids).toEqual(["a", "b", "c"]);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("keys and auth", () => {
  it("creates a key with the documented body", async () => {
    const f = vi.fn(async () => json({ data: { id: "key_1", api_key: "pv_live_new" } }, 201));
    const k = await client(f as unknown as typeof fetch).keys.create({ label: "ci", environment: "test" });
    expect(k.api_key).toBe("pv_live_new");
    const init = (f.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(JSON.parse(init.body as string)).toEqual({ label: "ci", environment: "test" });
  });

  it("device login never sends the Authorization header", async () => {
    const f = vi.fn(async () => json({ data: { api_key: "pv_live_x" } }));
    await client(f as unknown as typeof fetch).deviceLoginComplete({
      email: "a@b.co",
      code: "123456",
      replaceExisting: true,
    });
    const [, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect((init.headers as Record<string, string>)["Authorization"]).toBeUndefined();
    expect(JSON.parse(init.body as string)).toMatchObject({ replace_existing: true });
  });

  it("URL-encodes ids", async () => {
    const f = vi.fn(async () => json({ data: { deleted: true } }));
    await client(f as unknown as typeof fetch).keys.revoke("key/1");
    expect((f.mock.calls[0] as unknown as [URL])[0].pathname).toBe("/v1/keys/key%2F1");
  });
});

const GENERATED = {
  ...IMG,
  optimized_url: "https://img.pixelvault.dev/p/i.png?fmt=auto&q=85",
  generation: { model: "flux-1-schnell", credits_charged: 1, credits_remaining: 9 },
};

describe("images.generate", () => {
  it("POSTs the prompt as JSON with snake_case options and returns the generation block", async () => {
    const f = vi.fn(async () => json({ data: GENERATED }, 201));
    const img = await client(f as unknown as typeof fetch).images.generate({
      prompt: "a red bicycle",
      model: "lucid-origin",
      folder: "heroes",
      expiresIn: 3600,
      visibility: "private",
      signExpiresIn: 600,
    });
    expect(img.generation.credits_remaining).toBe(9);
    expect(img.optimized_url).toContain("fmt=auto");
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe("https://api.pixelvault.dev/v1/images/generate");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer pv_live_test");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({
      prompt: "a red bicycle",
      model: "lucid-origin",
      folder: "heroes",
      expires_in: 3600,
      visibility: "private",
      sign_expires_in: 600,
    });
  });

  it("outlives the client's default timeout (gpt-image-2 takes ~90 s)", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const f = vi.fn(
        (_url: URL, init: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            signal = init.signal ?? undefined;
            signal?.addEventListener("abort", () => reject(signal!.reason));
            setTimeout(() => resolve(json({ data: GENERATED }, 201)), 90_000);
          }),
      );
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
      const p = client(f as unknown as typeof fetch).images.generate({ prompt: "x", model: "gpt-image-2" });
      await vi.advanceTimersByTimeAsync(90_000);
      const img = await p;
      expect(img.generation).toBeDefined();
      expect(timeoutSpy).toHaveBeenCalledWith(180_000);
      expect(f).toHaveBeenCalledTimes(1);
      timeoutSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends only the prompt when no options are set", async () => {
    const f = vi.fn(async () => json({ data: GENERATED }, 201));
    await client(f as unknown as typeof fetch).images.generate({ prompt: "a lake" });
    const [, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ prompt: "a lake" });
  });

  it("surfaces credit exhaustion with the API's code", async () => {
    const f = vi.fn(async () =>
      json({ error: { code: "generation_credits_exhausted", message: "0 left" } }, 402),
    );
    const err = await client(f as unknown as typeof fetch)
      .images.generate({ prompt: "x" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(PixelVaultError);
    expect(err.status).toBe(402);
    expect(err.code).toBe("generation_credits_exhausted");
  });

  it("is never retried after a 5xx, so a lost response cannot spend credits twice", async () => {
    const f = vi.fn(async () =>
      json({ error: { code: "generation_failed", message: "try again" } }, 502),
    );
    await expect(
      client(f as unknown as typeof fetch).images.generate({ prompt: "x" }),
    ).rejects.toMatchObject({ status: 502, code: "generation_failed" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("accepts a model id the SDK doesn't know yet", async () => {
    const f = vi.fn(async () => json({ data: GENERATED }, 201));
    await client(f as unknown as typeof fetch).images.generate({ prompt: "x", model: "future-model-9" });
    const [, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).model).toBe("future-model-9");
  });
});

describe("usage.get", () => {
  it("exposes credits, video quotas, and honest bandwidth", async () => {
    const f = vi.fn(async () =>
      json({
        data: {
          plan: "free",
          generation: { credits_used: 1, credits_limit: 10, credits_remaining: 9 },
          video_optimization: {
            seconds_used: 11,
            seconds_limit: 120,
            seconds_remaining: 109,
          },
          bandwidth: {
            status: "unavailable",
            used: null,
            remaining: null,
            limit: 1_073_741_824,
            unit: "bytes",
            accounting_period: "2026-11",
            resets_at: "2026-12-01T00:00:00.000Z",
            measured_at: null,
            freshness: "unavailable",
          },
        },
      }),
    );
    const u = await client(f as unknown as typeof fetch).usage.get();
    expect(u.generation?.credits_remaining).toBe(9);
    expect(u.video_optimization?.seconds_remaining).toBe(109);
    expect(u.bandwidth?.used).toBeNull();
    expect(u.bandwidth?.limit).toBe(1_073_741_824);
  });
});

describe("image metadata", () => {
  it("sends metadata as a JSON string in multipart uploads", async () => {
    const f = vi.fn(async () => json({ data: IMG }, 201));
    await client(f as unknown as typeof fetch).images.upload({
      file: new Uint8Array([1]),
      filename: "a.png",
      metadata: { env: "prod", n: 3 },
    });
    const [, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse((init.body as FormData).get("metadata") as string)).toEqual({ env: "prod", n: 3 });
  });

  it("sends metadata in the JSON body for url imports", async () => {
    const f = vi.fn(async () => json({ data: IMG }, 201));
    await client(f as unknown as typeof fetch).images.upload({ url: "https://example.com/a.png", metadata: { a: 1 } });
    const [, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ url: "https://example.com/a.png", metadata: { a: 1 } });
  });

  it("list/listAll send the metadata filter as a JSON query param and omit it when empty", async () => {
    const f = vi.fn(async () => json({ data: [], meta: { total: 0, page: 1, per_page: 20 } }));
    const pv = client(f as unknown as typeof fetch);
    await pv.images.list({ metadata: { env: "prod" } });
    const url = (f.mock.calls[0] as unknown as [URL])[0];
    expect(JSON.parse(url.searchParams.get("metadata") as string)).toEqual({ env: "prod" });
    await pv.images.list({ metadata: {} });
    expect((f.mock.calls[1] as unknown as [URL])[0].searchParams.has("metadata")).toBe(false);
    for await (const _ of pv.images.listAll({ metadata: { a: 1 } })) void _;
    expect((f.mock.calls[2] as unknown as [URL])[0].searchParams.get("metadata")).toBe('{"a":1}');
  });

  it("updateMetadata PATCHes the object (or null) and returns the stored value", async () => {
    const f = vi.fn(async (_u: URL, init: RequestInit) =>
      json({ data: { id: "img_1", metadata: JSON.parse(String(init.body)).metadata } }),
    );
    const pv = client(f as unknown as typeof fetch);
    expect(await pv.images.updateMetadata("img_1", { a: 1 })).toEqual({ a: 1 });
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe("/v1/images/img_1");
    expect(init.method).toBe("PATCH");
    expect(await pv.images.updateMetadata("img_1", null)).toBeNull();
  });
});

describe("AI descriptions", () => {
  it("sends describe=true in multipart and JSON uploads, only when set", async () => {
    const f = vi.fn(async () => json({ data: IMG }, 201));
    const pv = client(f as unknown as typeof fetch);
    await pv.images.upload({ file: new Uint8Array([1]), filename: "a.png", describe: true });
    await pv.images.upload({ file: new Uint8Array([1]), filename: "a.png" });
    await pv.images.upload({ url: "https://example.com/a.png", describe: true });
    await pv.images.upload({ url: "https://example.com/a.png" });
    const call = (i: number) => (f.mock.calls[i] as unknown as [URL, RequestInit])[1];
    expect((call(0).body as FormData).get("describe")).toBe("true");
    expect((call(1).body as FormData).get("describe")).toBeNull();
    expect(JSON.parse(call(2).body as string).describe).toBe(true);
    expect(JSON.parse(call(3).body as string)).not.toHaveProperty("describe");
  });

  it("list/listAll send q and omit it when blank", async () => {
    const f = vi.fn(async () => json({ data: [], meta: { total: 0, page: 1, per_page: 20 } }));
    const pv = client(f as unknown as typeof fetch);
    await pv.images.list({ q: "invoice 4821" });
    expect((f.mock.calls[0] as unknown as [URL])[0].searchParams.get("q")).toBe("invoice 4821");
    await pv.images.list({ q: "  " });
    expect((f.mock.calls[1] as unknown as [URL])[0].searchParams.has("q")).toBe(false);
    for await (const _ of pv.images.listAll({ q: "cat" })) void _;
    expect((f.mock.calls[2] as unknown as [URL])[0].searchParams.get("q")).toBe("cat");
  });

  it("waitForDescription polls until done, returns failed/null immediately, gives up at the timeout", async () => {
    const states = [{ status: "pending" }, { status: "pending" }, { status: "done", alt: "A cat" }];
    let i = 0;
    const f = vi.fn(async () => json({ data: { ...IMG, description: states[Math.min(i++, states.length - 1)] } }));
    const pv = client(f as unknown as typeof fetch);
    const done = await pv.images.waitForDescription("img_1", { intervalMs: 1 });
    expect(done).toMatchObject({ status: "done", alt: "A cat" });
    expect(f).toHaveBeenCalledTimes(3);

    const failed = vi.fn(async () => json({ data: { ...IMG, description: { status: "failed", error: "describe_timeout" } } }));
    expect(await client(failed as unknown as typeof fetch).images.waitForDescription("img_1", { intervalMs: 1 })).toMatchObject({ status: "failed" });
    const none = vi.fn(async () => json({ data: { ...IMG, description: null } }));
    expect(await client(none as unknown as typeof fetch).images.waitForDescription("img_1", { intervalMs: 1 })).toBeNull();

    const pending = vi.fn(async () => json({ data: { ...IMG, description: { status: "pending" } } }));
    expect(await client(pending as unknown as typeof fetch).images.waitForDescription("img_1", { intervalMs: 1, timeoutMs: 5 })).toMatchObject({ status: "pending" });
  });
});

const VIDEO = {
  id: "vid_1",
  kind: "video",
  url: "https://img.pixelvault.dev/p/vid_1.mp4",
  original_url: "https://img.pixelvault.dev/p/vid_1.mp4",
  visibility: "public",
  mime_type: "video/mp4",
  size: 3,
  width: 1920,
  height: 1080,
  duration_seconds: 2,
  video_codec: "h264",
  audio_codec: "aac",
  has_audio: true,
  fast_start: true,
  social_compatible: true,
  compatibility_warnings: [],
  social_optimization: { status: "not_requested" },
  enrichment: { status: "not_requested" },
  filename: "clip.mp4",
  folder: null,
  collection_id: null,
  metadata: null,
  created_at: "2026-11-16T00:00:00Z",
};

describe("videos", () => {
  it("uploads bytes with lifecycle and replay-safety headers", async () => {
    const f = vi.fn(async () => json({ data: VIDEO }, 201));
    const video = await client(f as unknown as typeof fetch).videos.upload({
      file: new Uint8Array([1, 2, 3]),
      filename: "hello world.mp4",
      visibility: "private",
      signExpiresIn: 300,
      expiresIn: 3600,
      folder: "demos",
      collectionId: "col_1",
      metadata: { env: "test" },
      socialReady: true,
      idempotencyKey: "retry-1",
      sha256: "abc123",
    });
    expect(video.id).toBe("vid_1");
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe("/v1/videos");
    expect(init.body).toBeInstanceOf(Blob);
    expect(init.headers).toMatchObject({
      "Content-Type": "video/mp4",
      "X-PixelVault-Filename": "hello%20world.mp4",
      "X-PixelVault-Visibility": "private",
      "X-PixelVault-Sign-Expires-In": "300",
      "X-PixelVault-Expires-In": "3600",
      "X-PixelVault-Social-Ready": "true",
      "X-PixelVault-Folder": "demos",
      "X-PixelVault-Collection-Id": "col_1",
      "X-PixelVault-Metadata": "{\"env\":\"test\"}",
      "Idempotency-Key": "retry-1",
      "X-PixelVault-Content-SHA256": "abc123",
    });
  });

  it("imports an HTTPS video with the API field names", async () => {
    const f = vi.fn(async () => json({ data: VIDEO }, 201));
    await client(f as unknown as typeof fetch).videos.upload({
      url: "https://example.com/clip.mp4",
      filename: "clip.mp4",
      idempotencyKey: "import-1",
      metadata: { source: "demo" },
      socialReady: false,
    });
    const [, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(init.headers).toMatchObject({ "Idempotency-Key": "import-1" });
    expect(JSON.parse(init.body as string)).toMatchObject({
      url: "https://example.com/clip.mp4",
      filename: "clip.mp4",
      social_ready: false,
      metadata: { source: "demo" },
    });
  });

  it("supports resumable initiation, replay-safe parts, completion, and abort", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: { upload_id: "vup_1", asset_id: "vid_1", part_size: 2, size: 3, visibility: "private", expires_at: "2026-11-16T01:00:00Z" } }, 201))
      .mockResolvedValueOnce(json({ data: { part_number: 1, etag: "a", received: 2 } }))
      .mockResolvedValueOnce(json({ data: { part_number: 2, etag: "b", received: 1 } }))
      .mockResolvedValueOnce(json({ data: VIDEO }, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const pv = client(f as unknown as typeof fetch);
    const session = await pv.videos.createUpload({
      filename: "clip.mp4",
      size: 3,
      sha256: "whole",
      idempotencyKey: "resume-1",
      visibility: "private",
    });
    await pv.videos.uploadPart(session.upload_id, 1, new Uint8Array([1, 2]), { sha256: "part-1" });
    await pv.videos.uploadPart(session.upload_id, 2, new Uint8Array([3]));
    const completed = await pv.videos.completeUpload(session.upload_id, { socialReady: true, signExpiresIn: 120 });
    await pv.videos.abortUpload("vup_old");
    expect(completed.id).toBe("vid_1");
    expect((f.mock.calls[1] as unknown as [URL, RequestInit])[1]).toMatchObject({ method: "PUT" });
    expect((f.mock.calls[1] as unknown as [URL, RequestInit])[1].headers).toMatchObject({
      "X-PixelVault-Part-SHA256": "part-1",
    });
    expect((f.mock.calls[3] as unknown as [URL, RequestInit])[1].headers).toMatchObject({
      "X-PixelVault-Social-Ready": "true",
      "X-PixelVault-Sign-Expires-In": "120",
    });
  });

  it("runs the resumable convenience flow and replays each part safely", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: { upload_id: "vup_1", asset_id: "vid_1", part_size: 2, size: 3, visibility: "public", expires_at: "2026-11-16T01:00:00Z" } }, 201))
      .mockResolvedValueOnce(json({ data: { part_number: 1, etag: "a", received: 2 } }))
      .mockResolvedValueOnce(json({ data: { part_number: 2, etag: "b", received: 1 } }))
      .mockResolvedValueOnce(json({ data: VIDEO }, 201));
    const video = await client(f as unknown as typeof fetch).videos.uploadResumable({
      file: new Uint8Array([1, 2, 3]),
      filename: "clip.mp4",
      idempotencyKey: "resume-1",
    });
    expect(video.id).toBe("vid_1");
    expect(f).toHaveBeenCalledTimes(4);
    expect((f.mock.calls[1] as unknown as [URL, RequestInit])[1].headers).toHaveProperty("X-PixelVault-Part-SHA256");
  });

  it("gets, filters, updates, signs, queues jobs, and deletes", async () => {
    const f = vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.pathname === "/v1/videos" && init?.method === "GET") {
        return json({ data: [VIDEO], meta: { total: 1, page: 1, per_page: 20 } });
      }
      if (url.pathname.endsWith("/sign-url")) {
        return json({ data: { url: "https://signed.example/video.mp4?sig=x", enrichment: VIDEO.enrichment, expires: 123 } });
      }
      return json({ data: VIDEO });
    });
    const pv = client(f as unknown as typeof fetch);
    await pv.videos.get("vid/1");
    await pv.videos.list({ folder: "demos", collectionId: "col_1", metadata: { env: "test" } });
    await pv.videos.update("vid_1", { metadata: null, folder: "archive", collectionId: null });
    const signed = await pv.videos.signUrl("vid_1", { expiresIn: 300 });
    await pv.videos.optimize("vid_1");
    await pv.videos.enrich("vid_1");
    await pv.videos.analyze("vid_1");
    await pv.videos.createPoster("vid_1");
    await pv.videos.delete("vid_1");

    expect((f.mock.calls[0] as unknown as [URL])[0].pathname).toBe("/v1/videos/vid%2F1");
    expect((f.mock.calls[1] as unknown as [URL])[0].search).toContain("metadata=%7B%22env%22%3A%22test%22%7D");
    expect(JSON.parse((f.mock.calls[2] as unknown as [URL, RequestInit])[1].body as string)).toEqual({
      metadata: null,
      folder: "archive",
      collection_id: null,
    });
    expect(JSON.parse((f.mock.calls[3] as unknown as [URL, RequestInit])[1].body as string)).toEqual({ expires_in: 300 });
    expect(signed).toMatchObject({ url: "https://signed.example/video.mp4?sig=x", expires: 123 });
    expect((f.mock.calls[5] as unknown as [URL])[0].pathname).toBe("/v1/videos/vid_1/enrich");
  });

  it("waits for terminal state and distinguishes a local timeout", async () => {
    const complete = { ...VIDEO, enrichment: { status: "complete", job_id: "ven_1" } };
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: complete }))
      .mockResolvedValueOnce(json({ data: { ...VIDEO, social_optimization: { status: "processing", job_id: "vop_1" } } }));
    const pv = client(f as unknown as typeof fetch);
    await expect(pv.videos.waitForEnrichment("vid_1", { timeoutMs: 0 })).resolves.toMatchObject({
      status: "complete",
      timedOut: false,
    });
    await expect(pv.videos.waitForOptimization("vid_1", { timeoutMs: 0 })).resolves.toMatchObject({
      status: "processing",
      timedOut: true,
    });
  });
});

const AUDIO = {
  id: "aud_1",
  kind: "audio",
  url: "https://img.pixelvault.dev/p/aud_1.mp3",
  original_url: "https://img.pixelvault.dev/p/aud_1.mp3",
  visibility: "public",
  mime_type: "audio/mpeg",
  size: 3,
  container: "mp3",
  codec: "mp3",
  duration_seconds: 1.25,
  sample_rate: 44_100,
  channels: 2,
  filename: "clip.mp3",
  folder: null,
  collection_id: null,
  metadata: null,
  enrichment: { status: "not_requested" },
  created_at: "2026-11-16T00:00:00Z",
};

describe("audio", () => {
  it("uploads original bytes with lifecycle and retry-safety headers", async () => {
    const f = vi.fn(async () => json({ data: AUDIO }, 201));
    const audio = await client(f as unknown as typeof fetch).audio.upload({
      file: new Uint8Array([1, 2, 3]),
      filename: "hello world.ogg",
      visibility: "private",
      signExpiresIn: 300,
      expiresIn: 3600,
      folder: "episodes",
      collectionId: "col_1",
      metadata: { season: 1 },
      idempotencyKey: "audio-retry-1",
      sha256: "abc123",
    });
    expect(audio.id).toBe("aud_1");
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe("/v1/audio");
    expect(init.body).toBeInstanceOf(Blob);
    expect(init.headers).toMatchObject({
      "Content-Type": "audio/ogg",
      "X-PixelVault-Filename": "hello%20world.ogg",
      "X-PixelVault-Visibility": "private",
      "X-PixelVault-Sign-Expires-In": "300",
      "X-PixelVault-Expires-In": "3600",
      "X-PixelVault-Folder": "episodes",
      "X-PixelVault-Collection-Id": "col_1",
      "X-PixelVault-Metadata": "{\"season\":1}",
      "Idempotency-Key": "audio-retry-1",
      "X-PixelVault-Content-SHA256": "abc123",
    });
  });

  it("imports, filters, updates, signs, and deletes audio", async () => {
    const f = vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.pathname === "/v1/audio" && init?.method === "GET") {
        return json({ data: [AUDIO], meta: { total: 1, page: 1, per_page: 20 } });
      }
      if (url.pathname.endsWith("/sign-url")) {
        return json({ data: {
          url: "https://signed.example/audio.mp3?sig=x",
          original_url: "https://signed.example/audio.mp3?sig=x",
          expires: 123,
          visibility: "private",
          enrichment: { status: "not_requested" },
        } });
      }
      return json({ data: AUDIO }, init?.method === "POST" ? 201 : 200);
    });
    const pv = client(f as unknown as typeof fetch);
    await pv.audio.upload({
      url: "https://example.com/clip.mp3",
      filename: "clip.mp3",
      idempotencyKey: "import-audio-1",
      metadata: { source: "demo" },
    });
    await pv.audio.get("aud/1");
    await pv.audio.list({ folder: "episodes", collectionId: "col_1", metadata: { season: 1 } });
    await pv.audio.update("aud_1", { metadata: null, folder: "archive", collectionId: null });
    const signed = await pv.audio.signUrl("aud_1", { expiresIn: 300 });
    await pv.audio.delete("aud_1");

    expect(JSON.parse((f.mock.calls[0] as unknown as [URL, RequestInit])[1].body as string)).toMatchObject({
      url: "https://example.com/clip.mp3",
      filename: "clip.mp3",
      metadata: { source: "demo" },
    });
    expect((f.mock.calls[1] as unknown as [URL])[0].pathname).toBe("/v1/audio/aud%2F1");
    expect((f.mock.calls[2] as unknown as [URL])[0].search).toContain("metadata=%7B%22season%22%3A1%7D");
    expect(JSON.parse((f.mock.calls[3] as unknown as [URL, RequestInit])[1].body as string)).toEqual({
      metadata: null,
      folder: "archive",
      collection_id: null,
    });
    expect(signed).toMatchObject({ url: "https://signed.example/audio.mp3?sig=x", expires: 123 });
  });

  it("starts and waits for audio transcription without cancelling on local timeout", async () => {
    const complete = {
      ...AUDIO,
      enrichment: {
        job_id: "aen_1",
        status: "complete",
        transcript: {
          status: "complete",
          text_url: "https://img.pixelvault.dev/p/aud_1.transcript.txt",
        },
      },
    };
    const running = {
      ...AUDIO,
      enrichment: { job_id: "aen_1", status: "processing" },
    };
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: running }, 202))
      .mockResolvedValueOnce(json({ data: complete }))
      .mockResolvedValueOnce(json({ data: running }));
    const pv = client(f as unknown as typeof fetch);

    await expect(pv.audio.enrich("aud/1")).resolves.toMatchObject({
      enrichment: { job_id: "aen_1", status: "processing" },
    });
    await expect(pv.audio.waitForEnrichment("aud_1", { timeoutMs: 0 })).resolves.toMatchObject({
      status: "complete",
      timedOut: false,
      audio: { enrichment: { transcript: { text_url: expect.stringContaining(".txt") } } },
    });
    await expect(pv.audio.waitForEnrichment("aud_1", { timeoutMs: 0 })).resolves.toMatchObject({
      status: "processing",
      timedOut: true,
    });
    expect((f.mock.calls[0] as unknown as [URL])[0].pathname).toBe("/v1/audio/aud%2F1/enrich");
  });

  it("rejects a direct upload whose content type cannot be inferred", async () => {
    const f = vi.fn();
    await expect(client(f as unknown as typeof fetch).audio.upload({
      file: new Uint8Array([1, 2, 3]),
      filename: "clip.bin",
    })).rejects.toThrow("MP3, WAV, M4A, or OGG");
    expect(f).not.toHaveBeenCalled();
  });

  it("rejects direct audio above the approved global ceiling before fetching", async () => {
    const f = vi.fn();
    await expect(client(f as unknown as typeof fetch).audio.upload({
      file: new Uint8Array(25_000_001),
      filename: "clip.mp3",
    })).rejects.toThrow("25,000,000 bytes");
    expect(f).not.toHaveBeenCalled();
  });
});

describe("customDomains", () => {
  it("lists capacity and manages encoded domain ids", async () => {
    const domain = {
      id: "dom/1",
      project_id: "proj_1",
      hostname: "media.example.com",
      status: "active",
      hostname_status: "active",
      certificate_status: "active",
      ready: true,
      cname_target: "custom.pvcdn.dev",
      ownership_verification: null,
      created_at: "2026-11-18T00:00:00Z",
      updated_at: "2026-11-18T00:00:00Z",
    };
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: [domain], meta: { limit: 1, total: 1, project_total: 1, cname_target: "custom.pvcdn.dev" } }))
      .mockResolvedValueOnce(json({ data: domain }, 201))
      .mockResolvedValueOnce(json({ data: domain }))
      .mockResolvedValueOnce(json({ data: { id: "dom/1", deleted: true } }));
    const domains = client(f as unknown as typeof fetch).customDomains;

    await expect(domains.list()).resolves.toMatchObject({ meta: { limit: 1 }, data: [{ ready: true }] });
    await expect(domains.create("media.example.com")).resolves.toMatchObject({ hostname: "media.example.com" });
    await expect(domains.refresh("dom/1")).resolves.toMatchObject({ ready: true });
    await expect(domains.delete("dom/1")).resolves.toBeUndefined();

    expect((f.mock.calls[1] as unknown as [URL, RequestInit])[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ hostname: "media.example.com" }),
    });
    expect((f.mock.calls[2] as unknown as [URL])[0].pathname).toBe("/v1/custom-domains/dom%2F1/refresh");
    expect((f.mock.calls[3] as unknown as [URL])[0].pathname).toBe("/v1/custom-domains/dom%2F1");
  });
});

describe("exports", () => {
  it("starts, waits for, and downloads media exports as bytes", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({
        job_id: "exp_1",
        status: "pending",
        image_count: 2,
        video_count: 1,
        audio_count: 1,
        asset_count: 4,
        status_url: "/v1/export-jobs/exp_1",
      }, 202))
      .mockResolvedValueOnce(json({
        id: "exp_1",
        status: "complete",
        image_count: 2,
        video_count: 1,
        audio_count: 1,
        asset_count: 4,
        processed_count: 4,
        bytes: 4,
        created_at: "2026-11-16T00:00:00Z",
        expires_at: "2026-11-17T00:00:00Z",
        download_url: "/v1/export-jobs/exp_1/download",
      }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { "content-type": "application/x-tar" },
      }));
    const pv = client(f as unknown as typeof fetch);
    const started = await pv.exports.start();
    const waited = await pv.exports.wait(started.job_id, { timeoutMs: 0 });
    const archive = await pv.exports.download(started.job_id);
    expect(started.video_count).toBe(1);
    expect(started.audio_count).toBe(1);
    expect(waited).toMatchObject({ timedOut: false, job: { status: "complete" } });
    expect(Array.from(new Uint8Array(archive))).toEqual([1, 2, 3, 4]);
    expect((f.mock.calls[2] as unknown as [URL, RequestInit])[1].headers).toMatchObject({
      Accept: "application/x-tar",
    });
  });
});

describe("presets, projects, and signed transforms", () => {
  it("lists, upserts, and deletes custom transform presets", async () => {
    const preset = {
      name: "avatar",
      params: { w: 256, h: 256, fit: "cover", gravity: "face", dpr: 2, fmt: "auto" },
      created_at: "2026-11-26T00:00:00Z",
      updated_at: "2026-11-26T00:00:00Z",
    };
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          data: [preset],
          meta: {
            limit: 5,
            total: 1,
            strict_transforms: false,
            builtin_presets: ["s", "m", "l", "social", "square", "portrait"],
          },
        }),
      )
      .mockResolvedValueOnce(json({ data: preset }, 201))
      .mockResolvedValueOnce(json({ data: { deleted: true, name: "avatar" } }));

    const pv = client(f as unknown as typeof fetch);
    await expect(pv.presets.list()).resolves.toMatchObject({
      data: [{ name: "avatar" }],
      meta: { limit: 5, strict_transforms: false },
    });
    await expect(
      pv.presets.upsert("avatar", { w: 256, h: 256, fit: "cover", gravity: "face", dpr: 2, fmt: "auto" }),
    ).resolves.toMatchObject({ name: "avatar" });
    await expect(pv.presets.delete("avatar")).resolves.toBeUndefined();

    expect((f.mock.calls[1] as unknown as [URL, RequestInit])[0].pathname).toBe("/v1/presets/avatar");
    expect((f.mock.calls[1] as unknown as [URL, RequestInit])[1]).toMatchObject({
      method: "PUT",
      body: JSON.stringify({
        params: { w: 256, h: 256, fit: "cover", gravity: "face", dpr: 2, fmt: "auto" },
      }),
    });
    expect((f.mock.calls[2] as unknown as [URL, RequestInit])[1]).toMatchObject({ method: "DELETE" });
  });

  it("manages projects and toggles strictTransforms", async () => {
    const proj = {
      id: "proj/1",
      name: "Main",
      strict_transforms: false,
      created_at: "2026-11-26T00:00:00Z",
      current: true,
    };
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: [proj], meta: { limit: 1, total: 1 } }))
      .mockResolvedValueOnce(json({ data: { ...proj, id: "proj_2", name: "Staging" } }, 201))
      .mockResolvedValueOnce(json({ data: { ...proj, strict_transforms: true } }))
      .mockResolvedValueOnce(json({ data: { deleted: true, id: "proj/1" } }));

    const pv = client(f as unknown as typeof fetch);
    await expect(pv.projects.list()).resolves.toMatchObject({ data: [{ id: "proj/1" }], meta: { limit: 1 } });
    await expect(pv.projects.create("Staging")).resolves.toMatchObject({ id: "proj_2", name: "Staging" });
    await expect(pv.projects.update("proj/1", { strictTransforms: true })).resolves.toMatchObject({
      strict_transforms: true,
    });
    await expect(pv.projects.delete("proj/1")).resolves.toBeUndefined();

    expect((f.mock.calls[2] as unknown as [URL, RequestInit])[0].pathname).toBe("/v1/projects/proj%2F1");
    expect((f.mock.calls[2] as unknown as [URL, RequestInit])[1]).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ strict_transforms: true }),
    });
  });

  it("sends transforms in images.signUrl", async () => {
    const f = vi.fn().mockResolvedValueOnce(
      json({
        data: {
          url: "https://img.pixelvault.dev/p/cp/i/img_1.png?token=sig&expires=1900000000&w=800&fmt=auto",
          expires: 1900000000,
          expires_at: "2026-11-26T12:00:00Z",
        },
      }),
    );

    const pv = client(f as unknown as typeof fetch);
    const signed = await pv.images.signUrl("img_1", {
      expiresIn: 1800,
      transforms: { w: 800, fmt: "auto", watermark: "img_logo.png", watermark_pos: "bottom-right" },
    });
    expect(signed.url).toContain("w=800");
    expect((f.mock.calls[0] as unknown as [URL, RequestInit])[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        expires_in: 1800,
        transforms: { w: 800, fmt: "auto", watermark: "img_logo.png", watermark_pos: "bottom-right" },
      }),
    });
  });
});

describe("media.save", () => {
  it("posts a URL with snake_case options and the retry key", async () => {
    const f = vi.fn(async () => json({ data: { id: "vid_1", kind: "video" } }, 201));
    const asset = await client(f as unknown as typeof fetch).media.save({
      url: "https://replicate.delivery/out.mp4",
      socialReady: true,
      collectionId: "col_1",
      idempotencyKey: "run-7f3a",
    });
    expect(asset).toMatchObject({ kind: "video" });
    const [url, init] = f.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe("/v1/media");
    expect(JSON.parse(init.body as string)).toEqual({
      url: "https://replicate.delivery/out.mp4",
      collection_id: "col_1",
      social_ready: true,
    });
    expect(init.headers).toMatchObject({ "Idempotency-Key": "run-7f3a" });
  });

  it("sends base64 data and requires exactly one source", async () => {
    const f = vi.fn(async () => json({ data: { id: "img_1", kind: "image" } }, 201));
    const pv = client(f as unknown as typeof fetch);
    await pv.media.save({ data: "data:image/png;base64,iVBOR", filename: "a.png" });
    const init = (f.mock.calls[0] as unknown as [URL, RequestInit])[1];
    expect(JSON.parse(init.body as string)).toEqual({ data: "data:image/png;base64,iVBOR", filename: "a.png" });
    expect(init.headers).not.toHaveProperty("Idempotency-Key");
    await expect(pv.media.save({} as never)).rejects.toThrow(TypeError);
    await expect(pv.media.save({ url: "https://a/b.png", data: "iVBOR" } as never)).rejects.toThrow(TypeError);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("collections", () => {
  const col = {
    id: "col_1",
    type: "ci_build",
    name: "gh-run-42",
    visibility: "public",
    metadata: { pr_number: 42 },
    expires_at: null,
    closed_at: null,
    created_at: "2026-12-01T00:00:00Z",
  };

  it("creates, gets and closes", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: col }, 201))
      .mockResolvedValueOnce(json({ data: { ...col, assets: [{ id: "vid_1", kind: "video" }], images: [] } }))
      .mockResolvedValueOnce(json({ data: { ...col, closed_at: "2026-12-01T01:00:00Z" } }));
    const pv = client(f as unknown as typeof fetch);

    await expect(pv.collections.create({ type: "ci_build", name: "gh-run-42", expiresIn: 600 })).resolves.toMatchObject({
      id: "col_1",
    });
    await expect(pv.collections.get("col_1")).resolves.toMatchObject({ assets: [{ kind: "video" }] });
    await expect(pv.collections.close("col_1")).resolves.toMatchObject({ closed_at: "2026-12-01T01:00:00Z" });

    const calls = f.mock.calls as unknown as [URL, RequestInit][];
    expect(JSON.parse(calls[0][1].body as string)).toEqual({ type: "ci_build", name: "gh-run-42", expires_in: 600 });
    expect(calls[2][0].pathname).toBe("/v1/collections/col_1/close");
    expect(calls[2][1]).toMatchObject({ method: "POST" });
  });

  it("listAll walks pages with the filters and stops at total", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ data: [col, { ...col, id: "col_2" }], meta: { page: 1, per_page: 2, total: 3 } }))
      .mockResolvedValueOnce(json({ data: [{ ...col, id: "col_3" }], meta: { page: 2, per_page: 2, total: 3 } }));
    const pv = client(f as unknown as typeof fetch);

    const ids: string[] = [];
    for await (const c of pv.collections.listAll({ type: "ci_build", perPage: 2 })) ids.push(c.id);

    expect(ids).toEqual(["col_1", "col_2", "col_3"]);
    expect(f).toHaveBeenCalledTimes(2);
    const first = (f.mock.calls[0] as unknown as [URL, RequestInit])[0];
    expect(Object.fromEntries(first.searchParams)).toEqual({ type: "ci_build", page: "1", per_page: "2" });
  });
});
