import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { candidateSlot } from "./market-clock.mjs";
import { registerStorageIntercept, serveStorage } from "./r2-writer-gateway.mjs";

const productionBucket = "market-river-archive";
const scratchBucket = "market-river-archive-native-rehearsal";
const fixturePrompt = "{weather} {time_of_day} {market_condition}";
const fixturePromptKey = "prompts/river_city/versions/rehearsal.txt";
const fixtureImage = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==";
const imageKey = "images/2026/12/02/close-rehearsal-sunny.png";
const metadataKey = "metadata/2026/12/02/close-rehearsal-sunny.json";

export class ArchiveGateway extends WorkerEntrypoint {
  async fetch(request) {
    return serveStorage(request, this.env.ARCHIVE, this.ctx.props);
  }
}

export class MarketRiverWriter extends DurableObject {
  busy = false;

  async #withStorageContainer({ internet, prefix = "", module, env }) {
    const container = this.ctx.container;
    if (this.busy || !container || container.running) throw new Error("Writer unavailable or busy");
    this.busy = true;
    let started = false;
    let stage = "intercept";
    try {
      const nonce = await registerStorageIntercept(container, opts => this.ctx.exports.ArchiveGateway(opts), prefix);
      stage = "image";
      const configuredImage = this.env.CONTAINER_IMAGE;
      const namedImage = container.images?.base;
      if (configuredImage !== undefined && !/^registry\.cloudflare\.com\/[a-f0-9]{32}\/[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$/.test(configuredImage)) {
        throw new Error("Writer image must be an immutable Cloudflare registry digest");
      }
      if (this.env.WRITER_MODE === "rehearsal" && !configuredImage && !namedImage) {
        throw new Error("Storage rehearsal requires the immutable writer image");
      }
      stage = "start";
      container.start({
        image: namedImage ?? configuredImage,
        instance: "basic",
        enableInternet: internet,
        entrypoint: ["sleep", "1200"],
      });
      started = true;
      stage = "timeout";
      await container.setInactivityTimeout(30_000);
      stage = "exec";
      const process = await container.exec(["python", "-m", module], {
        cwd: "/app",
        user: "worker",
        env: { ...env, R2_BINDING: "true", R2_INTERCEPT_NONCE: nonce },
      });
      return await process.output();
    } catch (err) {
      if (prefix) throw new StorageRehearsalFailure(stage);
      throw err;
    } finally {
      try {
        if (started) await container.destroy();
      } catch { /* inactivity timeout remains */ }
      this.busy = false;
    }
  }

  async writeSlot(timestamp) {
    if (this.env.WRITER_MODE !== "live") return { status: "disabled" };
    const slot = candidateSlot(timestamp);
    if (!slot) return { status: "not_candidate" };
    const delay = Date.now() - timestamp;
    if (delay < 0 || delay > 1_200_000) return { status: "expired" };
    if (this.env.S3_BUCKET !== productionBucket || !this.env.PUBLIC_BASE_URL || !this.env.ARCHIVE) {
      throw new Error("Required native writer bindings unavailable");
    }
    const secret = this.env.REPLICATE_API_TOKEN;
    const providerToken = typeof secret === "string" ? secret : await secret?.get();
    if (!providerToken) throw new Error("Provider secret unavailable");
    const scheduledAt = new Date(timestamp).toISOString();
    const output = await this.#withStorageContainer({
      internet: true, module: "app.main",
      env: {
        REPLICATE_API_TOKEN: providerToken,
        S3_BUCKET: productionBucket,
        PUBLIC_BASE_URL: this.env.PUBLIC_BASE_URL,
        IMAGE_PROVIDER: "replicate",
        SCHEDULE_NAME: "market-river-generator-" + slot,
        SCHEDULE_SLOT: slot,
        SCHEDULED_AT: scheduledAt,
        TASK_INPUT_JSON: JSON.stringify({ slot }),
        ALLOW_BUNDLED_PROMPT_FALLBACK: "false",
      },
    });
    const stdout = output.stdout instanceof ReadableStream
      ? await new Response(output.stdout).text() : new TextDecoder().decode(output.stdout);
    const messages = stdout.split("\n").flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
    const published = messages.find(event => event.message === "published latest manifest");
    const skip = messages.find(event => event.message === "market slot skipped by calendar");
    const status = published ? "published" : skip ? skip.reason : "not_published";
    // Never emit subprocess environment, provider body, request URL or traceback.
    console.log(JSON.stringify({ slot, scheduledAt, status, exitCode: output.exitCode }));
    return { status, exitCode: output.exitCode };
  }

  async runStorageRehearsal(timestamp) {
    if (!validRehearsal(this.env, timestamp)) return { status: "ineligible" };
    const runId = this.env.REHEARSAL_RUN_ID;
    const claimed = await this.ctx.storage.transaction(async txn => {
      const key = "native-rehearsal:" + runId;
      if (await txn.get(key)) return false;
      await txn.put(key, true);
      return true;
    });
    if (!claimed) return { status: "already_run" };
    const result = { first: false, restart: false };
    try {
      result.first = (await this.#rehearseStorage(runId, "first")).storageVerified;
      result.restart = (await this.#rehearseStorage(runId, "restart")).storageVerified;
    } catch (err) {
      // Only local enumerated failure labels. Never trust/emit provider error text.
      result.failureStage = err instanceof StorageRehearsalFailure ? err.message : "fixture-or-readback";
    }
    const status = result.first && result.restart ? "passed" : "failed";
    const receipt = { event: "native_r2_rehearsal", status, ...result };
    console.log(JSON.stringify(receipt));
    await this.env.ARCHIVE.put(`_rehearsal/${runId}/receipt.json`, JSON.stringify(receipt), {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    });
    return { status, ...result };
  }

  async #rehearseStorage(runId, phase) {
    if (this.env.WRITER_MODE !== "rehearsal" || this.env.S3_BUCKET !== scratchBucket
        || !this.env.ARCHIVE || this.env.REPLICATE_API_TOKEN
        || typeof runId !== "string" || !/^[a-f0-9]{32}$/.test(runId)
        || !["first", "restart"].includes(phase)) {
      throw new Error("Native storage rehearsal unavailable");
    }
    const prefix = `_rehearsal/${runId}/`;
    if (phase === "first") {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fixturePrompt));
      const sha256 = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
      const fixtures = {
        [fixturePromptKey]: fixturePrompt,
        "prompts/river_city/active.json": JSON.stringify({
          prompt_id: "river_city", version: "rehearsal", template_key: fixturePromptKey, sha256,
        }),
        "manifests/current.json": '{"latest":{"items":[]},"recent":{"items":[]}}',
      };
      for (const [key, body] of Object.entries(fixtures)) {
        const ok = await this.env.ARCHIVE.put(prefix + key, body, { onlyIf: { etagDoesNotMatch: "*" } });
        if (!ok) throw new Error("Rehearsal run ID has already been initialized");
      }
    }
    const output = await this.#withStorageContainer({
      internet: false, prefix, module: "app.native_r2_rehearsal",
      env: {
        S3_BUCKET: scratchBucket,
        PUBLIC_BASE_URL: "https://rehearsal.invalid",
        IMAGE_PROVIDER: "none",
        R2_REHEARSAL_PHASE: phase,
      },
    });
    if (output.exitCode !== 0) throw new StorageRehearsalFailure("fixture-process");
    const image = await this.env.ARCHIVE.get(prefix + imageKey);
    const bytes = image && new Uint8Array(await image.arrayBuffer());
    const metadata = await this.env.ARCHIVE.get(prefix + metadataKey);
    const pair = await this.env.ARCHIVE.get(prefix + "manifests/current.json");
    const metadataRecord = metadata && await metadata.json();
    const pairRecord = pair && await pair.json();
    const expected = atob(fixtureImage);
    const matches = bytes?.length === expected.length
      && bytes.every((byte, i) => byte === expected.charCodeAt(i));
    if (!matches || image.httpMetadata?.contentType !== "image/png"
        || metadata.httpMetadata?.contentType !== "application/json"
        || metadataRecord?.image !== imageKey || pairRecord?.latest?.items?.[0]?.image !== imageKey
        || pairRecord?.recent?.items?.[0]?.image !== imageKey) {
      throw new Error("Rehearsal artifact or paired feed readback failed");
    }
    return { storageVerified: true, phase, internet: false, provider: false };
  }
}

class StorageRehearsalFailure extends Error {}

function validRehearsal(env, timestamp, now = Date.now()) {
  const expires = Date.parse(env.REHEARSAL_EXPIRES_AT);
  return env.WRITER_MODE === "rehearsal" && env.S3_BUCKET === scratchBucket
    && Boolean(env.ARCHIVE) && !env.REPLICATE_API_TOKEN
    && typeof env.REHEARSAL_RUN_ID === "string" && /^[a-f0-9]{32}$/.test(env.REHEARSAL_RUN_ID)
    && Number.isFinite(expires) && expires > now && expires <= now + 15 * 60_000
    && Number.isFinite(timestamp) && timestamp <= now && timestamp >= now - 2 * 60_000;
}

export default {
  async fetch() { return new Response(null, { status: 404 }); },
  async scheduled(event, env, ctx) {
    if (env.WRITER_MODE === "rehearsal") {
      if (!validRehearsal(env, event.scheduledTime)) return;
      const result = await ctx.exports.MarketRiverWriter.getByName("native-rehearsal").runStorageRehearsal(event.scheduledTime);
      if (result.status === "failed") throw new Error("Native R2 storage rehearsal failed");
      return;
    }
    if (env.WRITER_MODE !== "live" || !candidateSlot(event.scheduledTime)) return;
    const result = await env.WRITER.getByName("production-writer").writeSlot(event.scheduledTime);
    if (result.exitCode) throw new Error("Market River did not publish");
  },
};
