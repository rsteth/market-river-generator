import assert from "node:assert/strict";
import test from "node:test";
import worker, { rewritePublicLinks } from "../../edge/preview.mjs";

const origin = "https://archive.example";
const aws = "https://market-river-generator-089089716476-dev.s3.us-east-1.amazonaws.com";
const image = "/images/2026/11/27/open-example-sunny.webp";

test("preview rewrites historical asset links only", () => {
  const payload = {
    items: [{ image_url: aws + image, private: aws + "/generation-claims/private.json" }],
    untrusted: "https://other.example" + image,
  };
  assert.deepEqual(rewritePublicLinks(payload, origin), {
    items: [{ image_url: origin + image, private: payload.items[0].private }],
    untrusted: payload.untrusted,
  });
});

test("private routes and writes never reach assets; public feeds support cross-origin clients", async () => {
  const lookups = [];
  const env = { SNAPSHOT: { fetch: async (request) => {
    lookups.push(new URL(request.url).pathname);
    return Response.json({ items: [{ image_url: aws + image }] });
  } } };
  for (const path of ["/prompts/river_city/active.json", "/pipeline-runs/private", "/"]) {
    const method = path === "/" ? "POST" : "GET";
    const result = await worker.fetch(new Request(origin + path, { method }), env);
    assert.equal(result.status, method === "POST" ? 405 : 404);
  }
  assert.deepEqual(lookups, []);
  const get = await worker.fetch(new Request(origin + "/manifests/latest.json?v=1"), env);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(get.headers.get("Cache-Control"), "no-store");
  assert.equal((await get.json()).items[0].image_url, origin + image);
  const head = await worker.fetch(new Request(origin + "/manifests/latest.json", { method: "HEAD" }), env);
  assert.equal(await head.text(), "");
  assert.deepEqual(lookups, ["/manifests/latest.json", "/manifests/latest.json"]);
});

test("R2 preview uses private binding and no static fallback", async () => {
  const keys = [];
  const env = { ARCHIVE: {
    async get(key) {
      keys.push(["get", key]);
      if (key !== "manifests/latest.json") return null;
      return {
        writeHttpMetadata(headers) { headers.set("Content-Type", "application/json"); },
        body: new Response(JSON.stringify({ items: [{ image_url: aws + image }] })).body,
      };
    },
    async head(key) {
      keys.push(["head", key]);
      if (key !== "manifests/latest.json") return null;
      return { writeHttpMetadata(headers) { headers.set("Content-Type", "application/json"); } };
    },
  } };
  const url = origin + "/manifests/latest.json";
  const result = await worker.fetch(new Request(url), env);
  assert.equal((await result.json()).items[0].image_url, origin + image);
  assert.equal((await worker.fetch(new Request(url, { method: "HEAD" }), env)).status, 200);
  assert.equal((await worker.fetch(new Request(origin + "/manifests/recent.json"), env)).status, 404);
  assert.equal((await worker.fetch(new Request(origin + "/generation-claims/secret"), env)).status, 404);
  assert.deepEqual(keys, [["get", "manifests/latest.json"], ["head", "manifests/latest.json"], ["get", "manifests/recent.json"]]);
});

test("atomic-mode legacy feed URLs expose only a selected view of the shared revision", async () => {
  const keys = [];
  const metadata = "/metadata/2026/11/27/open-example-sunny.json";
  const item = { image_url: aws + image, metadata_url: aws + metadata };
  const env = { ATOMIC_FEED: "1", ARCHIVE: {
    async get(key) {
      keys.push(key);
      return {
        writeHttpMetadata(headers) { headers.set("Content-Type", "application/json"); },
        body: JSON.stringify({ latest: { items: [{ ...item, label: "last" }] }, recent: { items: [{ ...item, label: "older" }] } }),
      };
    },
  } };
  for (const [view,label] of [["latest","last"],["recent","older"]]) {
    const resp = await worker.fetch(new Request(origin + "/manifests/" + view + ".json"), env);
    assert.equal(resp.status, 200);
    assert.match(resp.headers.get("Content-Type"), /^application\/json/);
    assert.deepEqual((await resp.json()).items, [
      { label, image_url: origin + image, metadata_url: origin + metadata },
    ]);
  }
  assert.equal((await worker.fetch(new Request(origin + "/manifests/current.json"), env)).status, 404);
  assert.deepEqual(keys, ["manifests/current.json", "manifests/current.json"]);
});
