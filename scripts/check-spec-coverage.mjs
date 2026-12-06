// Fails when the live API has an operation this SDK neither calls nor deliberately ignores.
// CI runs it on every push, PR and weekly, so an API addition turns this repo red until
// someone decides whether the SDK should cover it. (The spec-drift job only checks that the
// generated types are current; it can't tell a wrapped operation from an unwrapped one.)
//
// Coverage is read from the source: every `method: "X", path: `...`` request in src/ is
// matched to the spec's operations, so there is no hand-kept "covered" list to forget.
import { readdirSync, readFileSync } from "node:fs";

// Not wrapped on purpose. Keep the reason next to each group.
const IGNORED = new Set([
  // Dashboard-session (JWT) endpoints; an API key is rejected.
  "dashboard_upload", "dashboard_delete_image", "dashboard_list_images", "dashboard_describe_image",
  "dashboard_list_tags", "dashboard_update_upload", "claim_upload",
  "dashboard_bulk_delete_images", "dashboard_get_views", "dashboard_import_url",
  // The anonymous playground behind the browser tools.
  "playground_upload", "playground_generate", "playground_video_upload", "playground_audio_upload",
  // Billing: a person pays or cancels, so it is a dashboard/portal flow, not an SDK call.
  "start_checkout", "open_billing_portal",
  // Health and the CDN itself (a plain GET on the image URL).
  "health_check", "serve_image",
  // Advanced image, webhook and share-link surfaces are not wrapped yet.
  "describe_image", "edit_image", "list_image_tags", "get_views",
  "list_webhooks", "create_webhook", "update_webhook", "delete_webhook", "rotate_webhook_secret",
  "list_webhook_deliveries",
  "create_share_link", "list_share_links", "get_share_link", "revoke_share_link", "unlock_share_link",
]);

/** `/v1/images/${encodeURIComponent(id)}/sign-url` and `/v1/images/{id}/sign-url` → `/v1/images/{}/sign-url`. */
const shape = (path) => path.split("?")[0].replace(/\$\{[^}]*\}/g, "{}").replace(/\{[^}]*\}/g, "{}");

const res = await fetch("https://api.pixelvault.dev/openapi.json", {
  headers: { "User-Agent": "pixelvault-sdk-js-ci" },
});
if (!res.ok) throw new Error(`spec fetch failed: ${res.status}`);
const spec = await res.json();

const live = new Map(); // "GET /v1/images/{}" → operationId
for (const [path, item] of Object.entries(spec.paths)) {
  for (const [method, op] of Object.entries(item)) {
    if (op && typeof op === "object" && op.operationId) live.set(`${method.toUpperCase()} ${shape(path)}`, op.operationId);
  }
}

const covered = new Set();
const unknownCalls = [];
let methods = 0;
let parsed = 0;
for (const file of readdirSync("src").filter((f) => f.endsWith(".ts") && f !== "http.ts")) {
  const src = readFileSync(`src/${file}`, "utf8");
  methods += [...src.matchAll(/\bmethod:\s*"/g)].length;
  for (const [, method, , path] of src.matchAll(/method:\s*"(\w+)",\s*path:\s*([`"])([^`"]+)\2/g)) {
    parsed++;
    const op = live.get(`${method} ${shape(path)}`);
    if (op) covered.add(op);
    else unknownCalls.push(`${file}: ${method} ${path}`);
  }
}

const liveOps = new Set(live.values());
const problems = [];
if (parsed !== methods) {
  problems.push(`${methods - parsed} request(s) in src/ don't use the \`method: "X", path: \`...\`\` shape this check reads; keep that shape so coverage stays visible.`);
}
const uncovered = [...liveOps].filter((op) => !covered.has(op) && !IGNORED.has(op)).sort();
if (uncovered.length) problems.push(`New operations to wrap or add to IGNORED: ${uncovered.join(", ")}`);
if (unknownCalls.length) problems.push(`SDK calls that match no live operation:\n  ${unknownCalls.join("\n  ")}`);
const staleIgnored = [...IGNORED].filter((op) => !liveOps.has(op) || covered.has(op)).sort();
if (staleIgnored.length) problems.push(`Remove from IGNORED (gone from the API, or now wrapped): ${staleIgnored.join(", ")}`);

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`spec coverage ok: ${covered.size} covered, ${IGNORED.size} ignored`);
