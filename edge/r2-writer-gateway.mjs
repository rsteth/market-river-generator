export const STORAGE_HOST = "market-river-storage.invalid";

const pathPrefix = "/v1/objects/";
const pairKey = "manifests/current.json";
const claimKey = /^generation-claims\/\d{4}-\d{2}-\d{2}\/(open|midday|close)\.json$/;
const promptKey = /^prompts\/river_city\/(active\.json|versions\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}\.txt)$/;
const imageKey = /^images\/\d{4}\/\d{2}\/\d{2}\/(open|midday|close)-[a-z0-9-]{1,128}\.(webp|png|jpe?g)$/;
const jsonKey = /^(metadata|failures|pipeline-runs)\/\d{4}\/\d{2}\/\d{2}\/(open|midday|close)-[a-z0-9-]{1,128}\.json$/;
const imageMedia = { webp: "image/webp", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
const protocolHeaders = { "X-Market-River-Storage": "1", "Cache-Control": "no-store" };

export async function registerStorageIntercept(container, getEntrypoint, prefix = "") {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  await container.interceptOutboundHttp(STORAGE_HOST, getEntrypoint({ props: { nonce, prefix } }));
  return nonce;
}

export async function serveStorage(request, bucket, props) {
  const url = new URL(request.url);
  // No endpoint exists on the public Worker. Even an inadvertent external
  // binding to this entrypoint would lack the per-start nonce.
  if (!props?.nonce || request.headers.get("Authorization") !== `Bearer ${props.nonce}`
      || url.host !== STORAGE_HOST || url.protocol !== "http:" || url.search
      || !url.pathname.startsWith(pathPrefix)) {
    return new Response(null, { status: 403 });
  }
  const prefix = props.prefix ?? "";
  if (prefix && !/^_rehearsal\/[a-f0-9]{32}\/$/.test(prefix)) return reply(400);
  const key = url.pathname.slice(pathPrefix.length);
  const isClaim = claimKey.test(key);
  const isPair = key === pairKey;
  const image = imageKey.exec(key);
  const isJson = jsonKey.test(key);
  try {
    if (request.method === "GET" && (isPair || promptKey.test(key))) {
      const object = await bucket.get(prefix + key);
      if (!object) return reply(404);
      if (!object.body || !object.httpEtag) return reply(502);
      return new Response(object.body, { headers: {
        ...protocolHeaders, ETag: object.httpEtag,
        "Content-Type": key.endsWith(".txt") ? "text/plain; charset=utf-8" : "application/json",
      } });
    }
    if (request.method !== "PUT" || !(isClaim || isPair || image || isJson)) return reply(405);
    if (["If-Unmodified-Since", "If-Modified-Since", "If-Range"].some(h => request.headers.has(h))) {
      return reply(400);
    }
    const ifNoneMatch = request.headers.get("If-None-Match");
    const ifMatch = request.headers.get("If-Match");
    if ((isClaim && (ifNoneMatch !== "*" || ifMatch !== null))
        || (isPair && (ifNoneMatch !== null || !/^"[A-Za-z0-9._:-]{1,128}"$/.test(ifMatch ?? "")))
        || (!isClaim && !isPair && (ifNoneMatch !== null || ifMatch !== null))) return reply(400);
    const contentType = image ? imageMedia[image[2]] : "application/json";
    if (request.headers.get("Content-Type") !== contentType) return reply(415);
    const lengthText = request.headers.get("Content-Length") ?? "";
    const length = Number(lengthText);
    const limit = isClaim ? 1024 : (image ? 50 : 4) * 1024 * 1024;
    if (!/^[0-9]+$/.test(lengthText) || length < 1 || length > limit || !request.body) {
      return reply(413);
    }
    const options = { httpMetadata: { contentType } };
    // R2 parses the HTTP quote syntax itself. The publisher must neither
    // strip nor add quotes to the opaque HTTP ETag supplied on the GET.
    if (isClaim) options.onlyIf = new Headers({ "If-None-Match": ifNoneMatch });
    if (isPair) options.onlyIf = new Headers({ "If-Match": ifMatch });
    const result = await bucket.put(prefix + key, request.body, options);
    if (result === null) return reply(options.onlyIf ? 412 : 502);
    return reply(204);
  } catch {
    // A provider error or an ambiguous write never equals a failed condition.
    return reply(502);
  }
}

function reply(status) {
  return new Response(null, { status, headers: protocolHeaders });
}
