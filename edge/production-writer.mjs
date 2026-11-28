import { DurableObject } from "cloudflare:workers";
import { candidateSlot } from "./market-clock.mjs";

const required = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "REPLICATE_API_TOKEN",
  "R2_S3_ENDPOINT", "S3_BUCKET", "PUBLIC_BASE_URL"];

export class MarketRiverWriter extends DurableObject {
  async writeSlot(timestamp) {
    if (this.env.WRITER_MODE !== "live") return { status: "disabled" };
    const slot = candidateSlot(timestamp);
    if (!slot) return { status: "not_candidate" };
    const delay = Date.now() - timestamp;
    if (delay < 0 || delay > 1_200_000) return { status: "expired" };
    if (this.env.S3_BUCKET !== "market-river-archive" || required.some(key => !this.env[key])) {
      throw new Error("Required writer bindings unavailable");
    }
    const container = this.ctx.container;
    if (!container || container.running) throw new Error("Writer unavailable or busy");
    const scheduledAt = new Date(timestamp).toISOString();
    container.start({
      image: container.images.base,
      instance: "basic",
      enableInternet: true,
      entrypoint: ["sleep", "1200"],
    });
    await container.setInactivityTimeout(30_000);
    try {
      const process = await container.exec(["python", "-m", "app.main"], {
        cwd: "/app",
        user: "worker",
        env: {
          ...Object.fromEntries(required.map(key => [key, this.env[key]])),
          IMAGE_PROVIDER: "replicate",
          SCHEDULE_NAME: "market-river-generator-" + slot,
          SCHEDULE_SLOT: slot,
          SCHEDULED_AT: scheduledAt,
          TASK_INPUT_JSON: JSON.stringify({ slot }),
          ALLOW_BUNDLED_PROMPT_FALLBACK: "false",
        },
      });
      const output = await process.output();
      const messages = new TextDecoder().decode(output.stdout).split("\n").flatMap(line => {
        try { return [JSON.parse(line)]; } catch { return []; }
      });
      const published = messages.find(event => event.message === "published latest manifest");
      const skip = messages.find(event => event.message === "market slot skipped by calendar");
      const status = published ? "published" : skip ? skip.reason : "not_published";
      // Report bounded outcome fields only. Never emit a subprocess environment,
      // provider response body, request URL or free-form traceback.
      console.log(JSON.stringify({ slot, scheduledAt, status, exitCode: output.exitCode }));
      return { status, exitCode: output.exitCode };
    } finally {
      try { await container.destroy(); } catch { /* inactivity timeout remains */ }
    }
  }
}

export default {
  async fetch() { return new Response(null, { status: 404 }); },
  async scheduled(event, env) {
    if (env.WRITER_MODE !== "live" || !candidateSlot(event.scheduledTime)) return;
    const result = await env.WRITER.getByName("production-writer").writeSlot(event.scheduledTime);
    if (result.exitCode) throw new Error("Market River did not publish");
  },
};
