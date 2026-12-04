import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkSlot, MINUTE, planTick, recordOnce, verifyPublication } from "../../edge/publication-verifier.mjs";

const ORIGIN = "https://archive.invalid";
const WEATHER = ["sunny", "cloudy", "rainy"];
const baseId = (day, slot) => createHash("sha256").update(day + ":" + slot + ":" + WEATHER.join(","))
  .digest("hex").slice(0, 12);
const event = (date, slot, time) => [date, slot, time, baseId(date, slot)];
const calendar = {
  calendar: "NYSE", version: "5.4.0", maxWriterDelayMs: 20 * MINUTE, weather: WEATHER,
  startAt: "2026-11-01T07:00:00Z", endAt: "2027-02-01T08:00:00Z",
  events: [
    event("2026-11-25", "open", "2026-11-25T14:45:00Z"),
    event("2026-11-25", "midday", "2026-11-25T18:15:00Z"),
    event("2026-11-25", "close", "2026-11-25T21:20:00Z"),
    event("2026-11-27", "open", "2026-11-27T14:45:00Z"),
    event("2026-11-27", "close", "2026-11-27T18:20:00Z"),
    event("2027-01-29", "open", "2027-01-29T14:45:00Z"),
  ],
};
const plan = (time, floor = calendar.startAt) => planTick(calendar, Date.parse(time), floor);
const target = plan("2026-11-25T15:20:00Z").targets[0];
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR1sAAAAASUVORK5CYII=", "base64",
);
const digest = createHash("sha256").update(png).digest("hex");

class Archive {
  attempts = [];
  objects = new Map();
  set(path, body, type) {
    this.objects.set(path, [typeof body === "object" && !ArrayBuffer.isView(body) ? JSON.stringify(body) : body,
      type ?? "application/json"]);
  }
  async fetch(request) {
    this.attempts.push(request);
    const url = new URL(request.url);
    assert.equal(url.origin, ORIGIN);
    assert.equal(request.method, "GET");
    assert.equal(request.redirect, "error");
    assert.match(url.pathname, /^\/(manifests|images|metadata)\//);
    const data = this.objects.get(url.pathname);
    if (!data) return new Response(null, { status: 404 });
    return new Response(data[0], { headers: { "Content-Type": data[1] } });
  }
  build(forSlot = target) {
    const createdAt = new Date(forSlot.intended + 60_000).toISOString();
    this.items = WEATHER.map(weather => {
      const run = forSlot.baseId + "-" + weather;
      const stem = forSlot.date.replaceAll("-", "/") + "/" + forSlot.slot + "-" + run;
      const image = "/images/" + stem + ".png";
      const metadata = "/metadata/" + stem + ".json";
      const item = {
        date: forSlot.date, slot: forSlot.slot, weather, created_at: createdAt, run_id: run,
        image_url: ORIGIN + image, metadata_url: ORIGIN + metadata,
      };
      this.set(image, png, "image/png");
      this.set(metadata, {
        session_date: item.date, slot: item.slot, weather, run_id: run, created_at: createdAt,
        outputs: {
          image_url: item.image_url, metadata_url: item.metadata_url,
          image_s3_key: image.slice(1), metadata_s3_key: metadata.slice(1),
        },
      });
      return item;
    });
    this.set("/manifests/latest.json", { items: this.items });
    this.set("/manifests/recent.json", { items: this.items });
    return this;
  }
}

class Store {
  data = new Map();
  lock = Promise.resolve();
  get(key) { return this.data.get(key); }
  put(key, value) { this.data.set(key, value); }
  transaction(transaction) {
    const next = this.lock.then(() => transaction(this));
    this.lock = next.catch(() => {});
    return next;
  }
}

test("independent observations honor grace window and floor; only actual early close qualifies", () => {
  assert.deepEqual(plan("2026-11-25T15:19:59Z").targets, []);
  assert.equal(target.slot, "open");
  assert.equal(target.alert, false);
  assert.equal(plan("2026-11-25T15:30:00Z").targets[0].alert, true);
  assert.deepEqual(plan("2026-11-25T16:26:00Z").targets, []);
  assert.deepEqual(plan("2026-11-25T15:34:00Z", "2026-11-25T14:46:00Z").targets, []);
  assert.deepEqual(plan("2026-11-26T19:05:00Z"), { issue: null, targets: [] }); // Thanksgiving.
  assert.equal(plan("2026-11-27T19:05:00Z").targets[0].slot, "close");
  assert.deepEqual(plan("2026-11-27T22:05:00Z").targets, []); // no regular close on a half day.
  assert.deepEqual(plan("2026-11-28T15:30:00Z").targets, []); // Saturday.
});

test("not-started, due for renewal, and expired calendar report health, never missing pictures", async () => {
  assert.deepEqual(plan("2026-11-01T06:59:59Z"), { issue: "calendar_not_started", targets: [] });
  assert.equal(plan("2027-01-10T08:00:00Z").issue, null);
  assert.equal(plan("2027-01-11T08:00:00Z").issue, "calendar_renewal_due");
  assert.equal(plan("2027-01-29T15:30:00Z").targets[0].slot, "open");
  assert.deepEqual(plan("2027-02-01T08:00:00Z"), { issue: "calendar_expired", targets: [] });
  assert.equal(planTick({ ...calendar, weather: ["sunny"] }, Date.now(), calendar.startAt).issue,
    "calendar_configuration_invalid");
  const state = new Store();
  assert.equal(await recordOnce(state, "expiry:one", { status: "calendar_expired" }), true);
  assert.equal(await recordOnce(state, "expiry:one", { status: "calendar_expired" }), false);
});

test("complete ordinary and early-close sets prove all six exact objects without global network access", async t => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("no global network"); });
  const early = plan("2026-11-27T19:05:00Z").targets[0];
  for (const check of [target, early]) {
    const reader = new Archive().build(check);
    assert.deepEqual(await verifyPublication(reader, ORIGIN, check), {
      status: "published", imageSha256: { sunny: digest, cloudy: digest, rainy: digest },
    });
    assert.equal(reader.attempts.length, 8);
    assert(reader.attempts.every(request => request.method === "GET" && new URL(request.url).origin === ORIGIN));
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test("old, mixed, duplicate, or untrusted manifests cannot satisfy the target", async () => {
  const reader = new Archive().build();
  reader.set("/manifests/recent.json", { items: reader.items.slice(0, 1) });
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "manifest_incomplete_weather_set");
  reader.set("/manifests/recent.json", { items: Array(3).fill(reader.items[0]) });
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "manifest_wrong_weather_set");
  const old = { ...reader.items[0], created_at: "2026-11-25T13:00:00Z" };
  reader.set("/manifests/recent.json", { items: [old, ...reader.items.slice(1)] });
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "manifest_wrong_run");
  const injection = { ...reader.items[0], image_url: "https://replicate.invalid/do-not-call" };
  for (const view of ["latest", "recent"]) {
    reader.set("/manifests/" + view + ".json", { items: [injection, ...reader.items.slice(1)] });
  }
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "manifest_wrong_asset_path");
  assert.equal(reader.attempts.length, 8); // Feed checks only in all cases.
});

test("object availability, metadata identity and optional expected digest are checked separately", async () => {
  const reader = new Archive().build();
  const image = new URL(reader.items[0].image_url).pathname;
  const metadata = new URL(reader.items[0].metadata_url).pathname;
  const original = JSON.parse(reader.objects.get(metadata)[0]);
  reader.set(metadata, { ...original, weather: "rainy" });
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "metadata_wrong_run_or_asset");
  reader.set(metadata, original);
  reader.objects.delete(image);
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "image_missing");
  reader.set(image, Buffer.from("not an image"), "image/png");
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "image_invalid_signature");
  reader.set(image, png, "image/png");
  reader.set(metadata, { ...original, outputs: { ...original.outputs, image_sha256: "0".repeat(64) } });
  assert.equal((await verifyPublication(reader, ORIGIN, target)).reason, "image_checksum_mismatch");
});

test("pre-deadline reads retry; terminal alerts dedupe across duplicate invocations", async () => {
  const reader = new Archive().build();
  const state = new Store();
  const logs = [];
  const log = { info: message => logs.push(JSON.parse(message)), error: message => logs.push(JSON.parse(message)) };
  reader.set("/manifests/recent.json", { items: reader.items.slice(0, 2) });
  assert.equal(await checkSlot(state, reader, ORIGIN, target, target.intended + 35 * MINUTE, log), "retry");
  assert.equal(logs.length, 0);
  const terminal = { ...target, alert: true };
  const outcomes = await Promise.all([0, 1].map(() =>
    checkSlot(state, reader, ORIGIN, terminal, target.intended + 45 * MINUTE, log)));
  assert.deepEqual(outcomes.sort(), ["already_recorded", "not_verified"]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].alertId, "market-river:2026-11-25/open");
  assert.equal(logs[0].reason, "manifest_incomplete_weather_set");
  assert.match(logs[0].next, /do not delete claims/);
  const attempts = reader.attempts.length;
  assert.equal(await checkSlot(state, reader, ORIGIN, terminal, target.intended + 50 * MINUTE, log), "already_recorded");
  assert.equal(reader.attempts.length, attempts);
});

test("a partial set becoming complete on retry does not alert", async () => {
  const reader = new Archive().build();
  const state = new Store();
  const alerts = [];
  const log = { info() {}, error: message => alerts.push(message) };
  reader.set("/manifests/recent.json", { items: [] });
  assert.equal(await checkSlot(state, reader, ORIGIN, target, target.intended + 35 * MINUTE, log), "retry");
  reader.set("/manifests/recent.json", { items: reader.items });
  assert.equal(await checkSlot(state, reader, ORIGIN, target, target.intended + 40 * MINUTE, log), "published");
  assert.deepEqual(alerts, []);
});
