import { DurableObject } from "cloudflare:workers";

const decoder = new TextDecoder();

export class RenderProbe extends DurableObject {
  async execute(mode) {
    if (!["fixture", "batch"].includes(mode)) throw new Error("invalid mode");
    if (mode === "batch" && !this.env.REPLICATE_API_TOKEN) throw new Error("provider secret absent");

    const claimed = await this.ctx.storage.transaction(async (txn) => {
      if (await txn.get("used")) return false;
      await txn.put("used", true);
      return true;
    });
    if (!claimed) return { completed: false, duplicate: true };

    const container = this.ctx.container;
    if (!container) throw new Error("container unavailable");
    container.start({
      image: container.images.base,
      instance: "basic",
      enableInternet: mode === "batch",
      entrypoint: ["sleep", "300"],
    });
    await container.setInactivityTimeout(30_000);
    try {
      const cmd = mode === "batch" ? "app.container_batch" : "app.container_entrypoint";
      const process = await container.exec(["python", "-m", cmd], {
        cwd: "/app",
        user: "worker",
        env: mode === "batch" ? { REPLICATE_API_TOKEN: this.env.REPLICATE_API_TOKEN } : {},
      });
      const output = await process.output();
      if (output.exitCode !== 0) return { completed: false, exitCode: output.exitCode };
      if (mode === "fixture") return { completed: true, message: decoder.decode(output.stdout).trim() };
      if (output.stdout.byteLength > 7_000_000) throw new Error("fixture results too large");
      const results = JSON.parse(decoder.decode(output.stdout));
      if (!Array.isArray(results) || results.length !== 7) throw new Error("invalid batch result");
      for (const [i, row] of results.entries()) {
        if (row.i !== i || !["sunny", "cloudy", "rainy"].includes(row.weather)) throw new Error("invalid result");
        if (row.accepted) {
          const bytes = Uint8Array.from(atob(row.webp), (s) => s.charCodeAt(0));
          await this.env.TEST_OUTPUT.put(`_smoke/weekend-20261128/${i}-${row.weather}.webp`, bytes, {
            httpMetadata: { contentType: "image/webp" },
          });
        }
        delete row.webp;
      }
      await this.env.TEST_OUTPUT.put("_smoke/weekend-20261128/results.json", JSON.stringify(results));
      return { completed: true, results };
    } finally {
      try { await container.destroy(); } catch { /* inactivity timeout remains */ }
    }
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (request.method !== "POST" || !["/fixture", "/batch"].includes(path) || !token || !env.ENTRY_SHA256) {
      return new Response(null, { status: 404 });
    }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
    const expected = Uint8Array.from(env.ENTRY_SHA256.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
    if (expected.length !== hash.length || !crypto.subtle.timingSafeEqual(hash, expected)) {
      return new Response(null, { status: 404 });
    }
    const mode = path.slice(1);
    if (mode === "batch" && !env.REPLICATE_API_TOKEN) return new Response(null, { status: 503 });
    const object = env.RENDER.getByName(mode);
    try {
      return Response.json(await object.execute(mode), { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      console.error("Probe failed", err?.name);
      return Response.json({ completed: false, type: err?.name }, { status: 500 });
    }
  },
};
