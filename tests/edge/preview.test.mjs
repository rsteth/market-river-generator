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
