import { candidateSlot } from "./market-clock.mjs";

export const MINUTE = 60_000;
const FIRST_CHECK = 35 * MINUTE;
const ALERT_AFTER = 45 * MINUTE;
const LAST_CHECK = 100 * MINUTE;
const RENEW_WINDOW = 21 * 24 * 60 * MINUTE;
const JSON_LIMIT = 512 * 1024;
const IMAGE_LIMIT = 4 * 1024 * 1024;
const FETCH_TIMEOUT = 8_000;
const WEATHER = ["sunny", "cloudy", "rainy"];
const TYPES = { webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };

// The compiler reuses the writer's calendar and date/slot/weather identity.
// Runtime never guesses whether a day outside that coverage should have run.
export function planTick(calendar, timestamp, notBefore) {
  const start = Date.parse(calendar.startAt);
  const end = Date.parse(calendar.endAt);
  const floor = Date.parse(notBefore);
  const result = { issue: null, targets: [] };
  if (![start, end, floor, timestamp].every(Number.isFinite) || start >= end || floor >= end
      || calendar.calendar !== "NYSE" || calendar.version !== "5.4.0" || calendar.weather?.join(",") !== WEATHER.join(",")
      || !Array.isArray(calendar.events) || calendar.maxWriterDelayMs !== 20 * MINUTE) {
    result.issue = "calendar_configuration_invalid";
    return result;
  }
  if (timestamp < start) {
    result.issue = "calendar_not_started";
    return result;
  }
  if (timestamp < floor) return result;
  if (timestamp >= end) {
    result.issue = "calendar_expired";
    return result;
  }
  if (timestamp >= end - RENEW_WINDOW) result.issue = "calendar_renewal_due";
  for (const event of calendar.events) {
    if (!Array.isArray(event) || event.length !== 4) return { issue: "calendar_configuration_invalid", targets: [] };
    const [date, slot, time, baseId] = event;
    const intended = Date.parse(time);
    const lateness = timestamp - intended;
    if (intended < floor || lateness < FIRST_CHECK || lateness > LAST_CHECK) continue;
    if (!Number.isFinite(intended) || !/^\d{4}-\d\d-\d\d$/.test(date)
        || !/^[a-f0-9]{12}$/.test(baseId) || candidateSlot(intended) !== slot) {
      return { issue: "calendar_configuration_invalid", targets: [] };
    }
    result.targets.push({
      date, slot, intended, baseId, id: date + "/" + slot, alert: lateness >= ALERT_AFTER,
      deadline: intended + calendar.maxWriterDelayMs,
    });
  }
  return result;
}

class ReadFailure extends Error {}
function requireProof(ok, reason) {
  if (!ok) throw new ReadFailure(reason);
}

async function readBytes(reader, origin, path, kind, type, limit) {
  const response = await reader.fetch(new Request(origin + path, {
    method: "GET", redirect: "error", headers: { "Cache-Control": "no-store" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  }));
  requireProof(response.status !== 404, kind + "_missing");
  requireProof(response.ok && !response.redirected && response.body, "archive_unavailable");
  requireProof(response.headers.get("Content-Type")?.split(";")[0].trim() === type, kind + "_invalid_type");
  const readerStream = response.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await readerStream.read();
      if (done) break;
      size += value.byteLength;
      requireProof(size <= limit, kind + "_size_limit");
      chunks.push(value);
    }
  } catch (error) {
    // Cancellation is best effort; avoid blocking a verdict on a bad body.
    void readerStream.cancel().catch(() => {});
    throw error;
  } finally {
    readerStream.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  requireProof(size > 0, kind + "_empty");
  return bytes;
}

async function readJson(reader, origin, path, kind) {
  const bytes = await readBytes(reader, origin, path, kind, "application/json", JSON_LIMIT);
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new ReadFailure(kind + "_invalid_json"); }
}

function validImage(bytes, ext) {
  const ascii = (start, end) => String.fromCharCode(...bytes.slice(start, end));
  if (ext === "webp") {
    return bytes.length >= 20 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP"
      && new DataView(bytes.buffer).getUint32(4, true) + 8 === bytes.length
      && ["VP8 ", "VP8L", "VP8X"].includes(ascii(12, 16));
  }
  if (ext === "png") {
    return bytes.length >= 45 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
      && ascii(12, 16) === "IHDR" && ascii(bytes.length - 8, bytes.length - 4) === "IEND";
  }
  return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216
    && bytes.at(-2) === 255 && bytes.at(-1) === 217;
}

function selectWeather(feed, weather, target) {
  requireProof(Array.isArray(feed?.items), "manifest_invalid_items");
  const matching = feed.items.filter(item => item?.date === target.date && item.slot === target.slot);
  requireProof(matching.length === WEATHER.length, "manifest_incomplete_weather_set");
  const items = matching.filter(item => item.weather === weather);
  requireProof(items.length === 1, "manifest_wrong_weather_set");
  const item = items[0];
  const runId = target.baseId + "-" + weather;
  const created = Date.parse(item.created_at);
  requireProof(item.run_id === runId && created >= target.intended && created <= target.deadline,
    "manifest_wrong_run");
  return item;
}

export async function verifyPublication(reader, origin, target) {
  try {
    requireProof(typeof origin === "string" && new URL(origin).origin === origin && origin.startsWith("https://")
      && reader?.fetch, "watchdog_configuration_invalid");
    const [latest, recent] = await Promise.all(
      ["latest", "recent"].map(view => readJson(reader, origin, "/manifests/" + view + ".json", "manifest")),
    );
    const dir = target.date.replaceAll("-", "/");
    let createdAt;
    const objects = WEATHER.map(weather => {
      const a = selectWeather(latest, weather, target);
      const b = selectWeather(recent, weather, target);
      createdAt ??= a.created_at;
      requireProof(a.created_at === createdAt && b.created_at === createdAt
        && a.image_url === b.image_url && a.metadata_url === b.metadata_url, "manifests_disagree");
      const stem = dir + "/" + target.slot + "-" + a.run_id;
      const imageStem = "/images/" + stem + ".";
      const metadata = "/metadata/" + stem + ".json";
      const ext = Object.keys(TYPES).find(value => a.image_url === origin + imageStem + value);
      requireProof(ext && a.metadata_url === origin + metadata, "manifest_wrong_asset_path");
      return { item: a, ext, image: imageStem + ext, metadata };
    });
    const imageSha256 = {};
    for (const { item, ext, image, metadata } of objects) {
      const info = await readJson(reader, origin, metadata, "metadata");
      requireProof(info?.run_id === item.run_id && info.session_date === target.date
        && info.slot === target.slot && info.weather === item.weather && info.created_at === createdAt
        && info.outputs?.image_url === item.image_url && info.outputs?.metadata_url === item.metadata_url
        && info.outputs?.image_s3_key === image.slice(1) && info.outputs?.metadata_s3_key === metadata.slice(1),
      "metadata_wrong_run_or_asset");
      const bytes = await readBytes(reader, origin, image, "image", TYPES[ext], IMAGE_LIMIT);
      requireProof(validImage(bytes, ext), "image_invalid_signature");
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        value => value.toString(16).padStart(2, "0")).join("");
      // The currently deployed writer provides no expected image SHA. Record
      // observed bytes; compare with the expected digest if the writer adds it.
      if (Object.hasOwn(info.outputs, "image_sha256")) {
        requireProof(hash === info.outputs.image_sha256, "image_checksum_mismatch");
      }
      imageSha256[item.weather] = hash;
    }
    return { status: "published", imageSha256 };
  } catch (error) {
    return { status: "not_verified", reason: error instanceof ReadFailure ? error.message : "archive_unavailable" };
  }
}

export async function recordOnce(storage, key, result) {
  return storage.transaction(async transaction => {
    if (await transaction.get(key)) return false;
    await transaction.put(key, result);
    return true;
  });
}

// Only watchdog state is writable. Failed pre-deadline checks never mark a
// slot complete; the next cron will check it again without touching the writer.
export async function checkSlot(storage, reader, origin, target, now, log = console) {
  const key = "slot:" + target.id;
  if (await storage.get(key)) return "already_recorded";
  const result = await verifyPublication(reader, origin, target);
  if (result.status !== "published" && !target.alert) return "retry";
  const event = {
    event: result.status === "published" ? "market_river_slot_verified" : "market_river_publication_alert",
    alertId: "market-river:" + target.id,
    scheduledAt: new Date(target.intended).toISOString(),
    checkedAt: new Date(now).toISOString(),
    ...result,
  };
  if (result.status === "published") {
    if (!await recordOnce(storage, key, event)) return "already_recorded";
    log.info(JSON.stringify(event));
  } else {
    event.next = "Inspect writer outcomes and claims; do not delete claims or force a paid rerender.";
    if (!await recordAlertOnce(storage, key, event)) return "already_recorded";
  }
  return result.status;
}

const OUTBOX_PREFIX = "outbox:pending:";
const RECEIPT_PREFIX = "outbox:receipt:";
const OUTBOX_LIMIT = 8;

export async function recordAlertOnce(storage, key, event) {
  return storage.transaction(async transaction => {
    if (await transaction.get(key)) return false;
    await transaction.put(key, event);
    await transaction.put(OUTBOX_PREFIX + event.alertId, event);
    return true;
  });
}

export function submitAlertToWorkerLog(event) {
  console.error(JSON.stringify(event));
  // This only acknowledges the call returning, not log ingestion or delivery
  // to an operator. Never use this receipt as a claim that somebody was paged.
  return "worker_log_call_returned";
}

export class AlertOutbox {
  #active;

  constructor(storage, submit, now = Date.now) {
    this.storage = storage;
    this.submit = submit;
    this.now = now;
  }

  drain() {
    // Multiple inspect RPCs on one DO can interleave at awaits. Coalesce
    // in-flight drains; a replacement DO can continue from on-disk state.
    this.#active ??= this.#drain().finally(() => { this.#active = undefined; });
    return this.#active;
  }

  async #drain() {
    const batch = await this.storage.list({ prefix: OUTBOX_PREFIX, limit: OUTBOX_LIMIT });
    const remaining = { attempted: 0, acknowledged: 0, retry: 0 };
    for (const [key, event] of batch) {
      remaining.attempted++;
      try {
        const boundary = await this.submit(event);
        if (!["worker_log_call_returned", "synthetic_sink_accepted"].includes(boundary)) {
          throw new Error("Alert submission was not acknowledged");
        }
        // If execution stops between submit and this commit, the next tick
        // may submit again. Never acknowledge first: duplicates can be
        // coalesced by alertId, but a silently missing alert cannot.
        await this.storage.transaction(async transaction => {
          if (!await transaction.get(key)) return;
          await transaction.put(RECEIPT_PREFIX + event.alertId, {
            alertId: event.alertId,
            boundary,
            acknowledgedAt: new Date(this.now()).toISOString(),
            externalDelivery: "unverified",
          });
          await transaction.delete(key);
        });
        remaining.acknowledged++;
      } catch {
        // Keep the original event pending; avoid logging sink errors (external
        // systems may include sensitive URLs or tokens in error strings).
        remaining.retry++;
      }
    }
    return remaining;
  }
}

export async function inspectPublication(calendar, timestamp, env, storage, outbox, log = console) {
  try {
    const plan = planTick(calendar, timestamp, env.OBSERVE_NOT_BEFORE);
    if (plan.issue) {
      const event = {
        event: "market_river_watchdog_health",
        alertId: "market-river:watchdog:" + plan.issue + ":" + calendar.endAt,
        status: plan.issue,
        coverageEnds: calendar.endAt,
        next: "Rebuild from the writer's pinned NYSE calendar and deploy overlapping coverage.",
      };
      await recordAlertOnce(storage, event.alertId, event);
    }
    for (const target of plan.targets) {
      await checkSlot(storage, env.ARCHIVE_READER, env.ARCHIVE_ORIGIN, target, timestamp, log);
    }
  } finally {
    const drained = await outbox.drain();
    if (drained.retry) log.warn(JSON.stringify({ event: "market_river_outbox_retry", count: drained.retry }));
  }
}
