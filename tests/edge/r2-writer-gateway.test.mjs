import assert from "node:assert/strict";
import test from "node:test";
import { STORAGE_HOST, registerStorageIntercept, serveStorage } from "../../edge/r2-writer-gateway.mjs";

const nonce = "a".repeat(64);
const claim = "generation-claims/2026-12-02/close.json";
const pair = "manifests/current.json";
const prompt = "prompts/river_city/versions/river_city_v0.2.txt";
const image = "images/2026/12/02/close-b0-sunny.png";

function req(key, method = "GET", body, extra = {}) {
  return new Request(`http://${STORAGE_HOST}/v1/objects/${key}`, { method, body, headers: {
    Authorization: "Bearer " + nonce,
    ...(body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": String(body.length) }),
    ...extra,
  } });
}

class FixtureBucket {
  rows = new Map();
  async get(key) { return this.rows.get(key) ?? null; }
  async put(key, stream, { onlyIf, httpMetadata }) {
    const body = await new Response(stream).text();
    const old = this.rows.get(key);
    if ((old && onlyIf?.get("If-None-Match") === "*")
        || (onlyIf?.has("If-Match") && onlyIf.get("If-Match") !== old?.httpEtag)) return null;
    const row = { body, httpMetadata, httpEtag: old ? '"changed"' : '"initial"' };
    this.rows.set(key, row);
    return row;
  }
}

test("conditional contention allows one paid claim and rejects unconditional writes", async () => {
  const bucket = new FixtureBucket();
  const write = x => serveStorage(req(claim, "PUT", x, { "If-None-Match": "*" }), bucket, { nonce });
  const results = await Promise.all([write("one"), write("two")]);
  assert.deepEqual(results.map(x => x.status).sort(), [204, 412]);
  assert.equal(bucket.rows.get(claim).body, results[0].status === 204 ? "one" : "two");
  assert.equal((await serveStorage(req(claim, "PUT", "unsafe"), bucket, { nonce })).status, 400);
  assert.equal((await serveStorage(req(claim, "DELETE"), bucket, { nonce })).status, 405);
});

test("quoted ETag stays opaque, stale writes leave both views unchanged", async () => {
  const bucket = new FixtureBucket();
  bucket.rows.set(pair, { body: "prior", httpEtag: '"prior-quoted"' });
  const result = await serveStorage(req(pair), bucket, { nonce });
  assert.equal(result.headers.get("ETag"), '"prior-quoted"');
  const write = (body, tag) => serveStorage(req(pair, "PUT", body, { "If-Match": tag }), bucket, { nonce });
  assert.equal((await write('{"latest":{},"recent":{}}', result.headers.get("ETag"))).status, 204);
  assert.equal((await write("invalid", result.headers.get("ETag"))).status, 412);
  assert.equal(bucket.rows.get(pair).body, '{"latest":{},"recent":{}}');
  assert.equal((await write("invalid", "*")).status, 400);
});

test("missing objects, invalid access, and provider failure are distinguishable", async () => {
  const bucket = new FixtureBucket();
  assert.equal((await serveStorage(req(prompt), bucket, { nonce })).status, 404);
  const missingNonce = await serveStorage(req(prompt), bucket, { nonce: "bad" });
  assert.equal(missingNonce.status, 403);
  assert.equal(missingNonce.headers.get("X-Market-River-Storage"), null);
  assert.equal((await serveStorage(req(prompt, "PUT", "override"), bucket, { nonce })).status, 405);
  assert.equal((await serveStorage(req("prompts/river_city/versions/a%2Fb.txt"), bucket, { nonce })).status, 405);
  assert.equal((await serveStorage(req(image, "PUT", "abc"), bucket, { nonce })).status, 415);
  const result = await serveStorage(req(image, "PUT", "abc", { "Content-Type": "image/png" }), bucket, { nonce });
  assert.equal(result.status, 204);
  assert.equal(bucket.rows.get(image).httpMetadata.contentType, "image/png");
  const failing = { put() { throw new Error("write outcome unknown"); } };
  assert.equal((await serveStorage(req(claim, "PUT", "one", {"If-None-Match": "*"}), failing, { nonce })).status, 502);
});

test("restart registers a new nonce and rehearsal keys can’t leak outside scratch prefix", async () => {
  const calls = [];
  const options = { interceptOutboundHttp: (...args) => calls.push(args) };
  const prefix = "_rehearsal/" + "2".repeat(32) + "/";
  const nonceA = await registerStorageIntercept(options, x => x, prefix);
  const nonceB = await registerStorageIntercept(options, x => x, prefix);
  assert.notEqual(nonceA, nonceB);
  assert.deepEqual(calls, [[STORAGE_HOST, { props: { prefix, nonce: nonceA } }],
    [STORAGE_HOST, { props: { prefix, nonce: nonceB } }]]);
  const bucket = new FixtureBucket();
  await serveStorage(req(claim, "PUT", "winner", { "If-None-Match": "*" }), bucket, { prefix, nonce });
  assert.equal(bucket.rows.has(claim), false);
  assert.equal(bucket.rows.get(prefix + claim).body, "winner");
});
