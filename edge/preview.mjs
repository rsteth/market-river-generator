const sourceOrigin = "https://market-river-generator-089089716476-dev.s3.us-east-1.amazonaws.com";
const imagePath = /^\/images\/\d{4}\/\d{2}\/\d{2}\/(?:open|midday|close)-[a-z0-9-]+\.(?:webp|png|jpe?g)$/;
const metadataPath = /^\/metadata\/\d{4}\/\d{2}\/\d{2}\/(?:open|midday|close)-[a-z0-9-]+\.json$/;
const manifestPath = /^\/manifests\/(latest|recent)\.json$/;

export function rewritePublicLinks(value, origin) {
  if (typeof value === "string" && value.startsWith(sourceOrigin + "/")) {
    const path = value.slice(sourceOrigin.length);
    if (imagePath.test(path) || metadataPath.test(path)) return origin + path;
  }
  if (Array.isArray(value)) return value.map((item) => rewritePublicLinks(item, origin));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewritePublicLinks(item, origin)]));
  }
  return value;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers({
      "Access-Control-Allow-Origin": "*",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    });
    if (!["GET", "HEAD"].includes(request.method)) {
      headers.set("Allow", "GET, HEAD");
      return new Response(null, { status: 405, headers });
    }
    const json = metadataPath.test(url.pathname) || manifestPath.test(url.pathname);
    if (url.pathname !== "/" && !json && !imagePath.test(url.pathname)) {
      return new Response(null, { status: 404, headers });
    }
    const stored = env.ARCHIVE
      ? await readArchive(env.ARCHIVE, url.pathname, request.method, env.ATOMIC_FEED === "1")
      : await env.SNAPSHOT.fetch(new Request(url.origin + url.pathname));
    if (!stored.ok || stored.redirected) return new Response(null, { status: 404, headers });
    headers.set("Cache-Control", imagePath.test(url.pathname) ? "public, max-age=86400" : "no-store");
    if (json) {
      headers.set("Content-Type", "application/json");
      if (request.method === "HEAD") return new Response(null, { headers });
      const data = rewritePublicLinks(await stored.json(), url.origin);
      return new Response(JSON.stringify(data), { headers });
    }
    headers.set("Content-Type", stored.headers.get("Content-Type") || "application/octet-stream");
    return new Response(request.method === "HEAD" ? null : stored.body, { headers });
  },
};

async function readArchive(bucket, pathname, method, atomicFeed) {
  const feed = atomicFeed ? manifestPath.exec(pathname)?.[1] : undefined;
  const key = feed ? "manifests/current.json" : pathname === "/" ? "index.html" : pathname.slice(1);
  const object = method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
  if (!object) return new Response(null, { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (feed && method !== "HEAD") {
    const pair = await new Response(object.body).json();
    const manifest = pair?.[feed];
    if (!manifest || !Array.isArray(manifest.items)) return new Response(null, { status: 404 });
    return Response.json(manifest, { headers });
  }
  return new Response(method === "HEAD" ? null : object.body, { headers });
}
