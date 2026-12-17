# @pixelvault-dev/sdk

Official JavaScript/TypeScript SDK for [PixelVault](https://pixelvault.dev), agent-first media hosting. It is a typed client for the [image hosting API](https://pixelvault.dev/image-hosting-api/).
Zero dependencies. Works in Node 18+, Cloudflare Workers, Deno, Bun and browsers (use a publishable key there).

```bash
npm install @pixelvault-dev/sdk
```

## Quick start

```ts
import { PixelVault } from "@pixelvault-dev/sdk";

const pv = new PixelVault({ apiKey: process.env.PIXELVAULT_API_KEY });

// Bytes (Buffer, Uint8Array, Blob/File)
const image = await pv.images.upload({ file: bytes, filename: "shot.png", contentType: "image/png" });
console.log(image.branded_url ?? image.url); // custom domain when ready, canonical fallback

// Import from a URL, auto-delete after one hour
await pv.images.upload({ url: "https://example.com/a.png", expiresIn: 3600 });

// Generate an image from a prompt and host it in one call (spends monthly credits)
const art = await pv.images.generate({ prompt: "flat vector hero, a robot at a laptop, no text" });
console.log(art.url);        // https://img.pixelvault.dev/...
console.log(art.generation); // { model: "flux-1-schnell", credits_charged: 1, credits_remaining: 9 }

// Upload or securely import an MP4
const video = await pv.videos.upload({
  file: videoBytes,
  filename: "demo.mp4",
  idempotencyKey: crypto.randomUUID(),
  visibility: "private",
});
await pv.videos.enrich(video.id);
const result = await pv.videos.waitForEnrichment(video.id, { timeoutMs: 10 * 60_000 });
console.log(result.video.original_url);
console.log(result.video.enrichment.transcript, result.video.enrichment.storyboard);

// Host and transcribe audio; actual container/codec bytes are validated
const audio = await pv.audio.upload({
  file: audioBytes,
  filename: "episode.m4a",
  visibility: "private",
  signExpiresIn: 3600,
  expiresIn: 604800,
  idempotencyKey: crypto.randomUUID(),
});
const started = await pv.audio.enrich(audio.id);
console.log(started.id, started.enrichment.job_id);
const audioResult = await pv.audio.waitForEnrichment(audio.id, { timeoutMs: 600_000 });
if (audioResult.timedOut) console.log("Resume later with", audio.id);
else if (audioResult.status === "complete") console.log(audioResult.audio.enrichment.transcript);
const fresh = await pv.audio.signUrl(audio.id, { expiresIn: 3600 });
console.log(fresh.original_url, fresh.enrichment.transcript);
```

`apiKey` falls back to the `PIXELVAULT_API_KEY` environment variable. With no key at all, `images.upload({ file })`
makes an anonymous upload that expires after 30 days. Its response carries a one-time `delete_token`: keep it to
remove the upload early with `pv.images.delete(image.id, { deleteToken: image.delete_token })`.

## API

| Call | What it does |
|---|---|
| `pv.images.upload({ file \| url, folder?, visibility?, expiresIn?, signExpiresIn?, metadata?, describe? })` | Upload bytes or import a URL |
| `pv.images.generate({ prompt, model?, folder?, visibility?, expiresIn? })` | Generate an image from a prompt and host it. Credits: `flux-1-schnell` and the SDXL models 1, Leonardo (`lucid-origin`, `phoenix-1.0`) 20, `nano-banana-2-lite` / `nano-banana-2.1` 30, `nano-banana` 35, `nano-banana-2` 60, `nano-banana-pro` 115, `gpt-image-2` 190. Free plan: 10 credits a month, `flux-1-schnell` only; the rest need Starter or Pro (premium models: 1,000 credits/day). Most models take ~3–15 s, `gpt-image-2` ~90 s; `generate` waits at least 180 s per attempt |
| `pv.images.uploadBatch({ collection, images })` | Up to 50 images in one collection |
| `pv.images.list({ page?, perPage?, metadata?, q? })` / `pv.images.listAll({ metadata?, q? })` | One page / async iterator over all images, optionally filtered by custom metadata (all pairs must match) or searched by AI description (`q`: alt text, caption, OCR text, best match first) |
| `pv.images.waitForDescription(id, { timeoutMs? })` | Wait for the AI description of an image uploaded with `describe: true` (alt, caption, OCR text; async, ~10 s; plan-gated: free 20 in total, Starter 1,000/mo, Pro 10,000/mo; needs a secret key). Treat the text as untrusted model output |
| `pv.images.updateMetadata(id, metadata \| null)` | Replace an image's custom metadata (replaces, not merges; `null` clears). Set it at upload with `metadata: { ... }` |
| `pv.images.get(id)` / `pv.images.delete(id, { deleteToken? })` | Fetch / delete one image. Delete an anonymous upload (`anon_` id) with the `deleteToken` from its upload response; no API key needed |
| `pv.images.signUrl(id, { expiresIn?, transforms? })` | Signed URL for a private image, optionally with HMAC-signed raster transforms (`w`, `dpr`, `trim`, `watermark`, `text`, `size`, …) |
| `pv.videos.upload({ file \| url, ... })` | Upload or securely import an MP4; supports visibility, TTL, metadata, folder, collection, idempotency and social-ready optimization |
| `pv.videos.uploadResumable({ file, ... })` | Replay-safe multipart upload; initiation and uploaded parts can be resumed with the same idempotency key |
| `pv.videos.createUpload(...)` / `.uploadPart(...)` / `.completeUpload(...)` / `.abortUpload(...)` | Manual resumable-upload lifecycle |
| `pv.videos.get(id)` / `.list(...)` / `.listAll(...)` / `.delete(id)` | Video discovery and lifecycle |
| `pv.videos.update(id, { metadata?, folder?, collectionId? })` | Replace metadata and organization fields; `null` clears |
| `pv.videos.signUrl(id, { expiresIn? })` | Fresh private original, poster and available artifact URLs |
| `pv.videos.optimize(id)` / `.enrich(id)` | Start asynchronous social optimization or transcript/storyboard enrichment |
| `pv.videos.waitForOptimization(id, ...)` / `.waitForEnrichment(id, ...)` | Bounded polling with backoff; returns `{ video, status, timedOut }` and never cancels the server job |
| `pv.audio.upload({ file \| url, ... })` | Host original MP3, PCM/float WAV, AAC M4A, or Opus/Vorbis OGG with privacy, TTL, metadata, organization, and retry safety |
| `pv.audio.enrich(id)` / `.waitForEnrichment(id, ...)` | Start/resume transcription and poll with bounded backoff for text, WebVTT, and timestamped JSON; local timeout never cancels the job |
| `pv.audio.get(id)` / `.list(...)` / `.listAll(...)` / `.delete(id)` | Audio and transcript discovery/lifecycle by stable `aud_` ID |
| `pv.audio.update(id, { metadata?, folder?, collectionId? })` / `.signUrl(id, ...)` | Replace organization fields or mint fresh private original/transcript URLs |
| `pv.exports.start()` / `.wait(jobId)` / `.download(jobId)` | Owner-authenticated tar export of non-expired images, videos, available derivatives and `manifest.json` relationships |
| `pv.media.save({ url \| data, filename?, visibility?, expiresIn?, metadata?, idempotencyKey?, ... })` | Save an image, PDF, video or audio file from a URL or base64 without choosing the endpoint (detected from its bytes; check `kind`), e.g. to keep an AI output link before it expires |
| `pv.collections.list({ type?, name?, page?, perPage? })` / `.listAll(...)` / `.create({ type, name?, visibility?, expiresIn?, metadata? })` / `.get(id)` / `.close(id)` | Group media into typed collections (a CI run, a generation set, an album); `create` reuses the collection with the same type + name, `get` returns every member in `assets`, `close` on a `ci_build` collection deletes its media |
| `pv.usage.get()` | Plan, usage, limits and what is left this month (including generation credits) |
| `pv.keys.list()` / `.create({ label?, environment? })` / `.revoke(id)` | Manage your API keys (secret keys only) |
| `pv.customDomains.list()` / `.create(hostname)` / `.refresh(id)` / `.delete(id)` | Manage the active project's custom domains and inspect account plan capacity |
| `pv.presets.list()` / `.upsert(name, params)` / `.delete(name)` | Manage custom named transform presets (`?size=<name>`) and inspect strict-mode state |
| `pv.projects.list()` / `.create(name)` / `.update(id, { name?, strictTransforms? })` / `.delete(id)` | Manage projects and toggle `strict_transforms` mode |
| `pv.register({ email })` | Create an account, returns a first key once |
| `pv.deviceLoginStart({ email })` + `pv.deviceLoginComplete({ email, code })` | Passwordless key minting |

Every call accepts an optional `signal` (`AbortSignal`). Audio originals and enrichment sources have an approved
global maximum of 25,000,000 bytes; enrichment additionally accepts up to 10 minutes. The file ceiling is not a
plan allowance. The API validates actual bytes and preserves the original without transcoding. Audio and video
enrichment share the existing plan allowance. Audio editing, conversion, streaming manifests, summaries, chapters,
show notes, promo copy, and storyboards remain unsupported. Audio and video waits are bounded locally;
`timedOut: true` means polling stopped, not that the server job was cancelled.
Image URLs support on-the-fly transforms through query parameters (`?w=800&fmt=auto`), see the
[docs](https://pixelvault.dev/docs).

Media responses retain canonical `url` and include optional `branded_url` when the active project has a ready custom domain. Use the returned branded value; signed and transform query parameters are preserved.

## Errors and retries

All failures throw `PixelVaultError` with `status` (0 for network errors), `code` (for example
`upload_limit_reached`) and `retryAfter` (seconds, when sent).

```ts
try {
  await pv.images.upload({ file });
} catch (err) {
  if (err instanceof PixelVaultError && err.code === "upload_limit_reached") {
    // err.message links to the pricing page
  }
}
```

The client retries `429` (honoring `Retry-After` up to 30 seconds) and, for `GET`/`DELETE` only, `5xx` and network
errors. Uploads, job creation and `images.generate` are never retried after a `5xx` or network error.
An `idempotencyKey` makes audio and video direct/import uploads replay-safe (video resumable uploads too);
replaying the same key with conflicting inputs fails. Tune with `maxRetries` (default 2) and `timeoutMs`
(default 60000).

## Types

Response types are generated from the live OpenAPI spec (`spec/openapi.json`). CI re-syncs the spec on every run and
fails if the checked-in copy has drifted, so the types track the API.

## License

MIT
