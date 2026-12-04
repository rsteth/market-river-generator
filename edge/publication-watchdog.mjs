import { DurableObject } from "cloudflare:workers";
import calendar from "./watchdog-calendar.mjs";
import { AlertOutbox, inspectPublication, MINUTE, submitAlertToWorkerLog } from "./publication-verifier.mjs";

export class WatchdogState extends DurableObject {
  outbox = new AlertOutbox(this.ctx.storage, submitAlertToWorkerLog);

  async inspect(timestamp) {
    await inspectPublication(calendar, timestamp, this.env, this.ctx.storage, this.outbox);
  }
}

export default {
  fetch() { return new Response(null, { status: 404 }); },
  async scheduled(event, env) {
    const timestamp = Date.now();
    // Retries and modest delays may still observe a due slot, but a stale
    // invocation cannot synthesize old alerts or override calendar coverage.
    if (timestamp < event.scheduledTime || timestamp - event.scheduledTime > 15 * MINUTE) return;
    // Sweep during quiet ticks too. Pending alerts outlive a slot's catch-up
    // window and must not depend on another eligible slot or valid calendar.
    await env.WD_STATE.getByName("publication").inspect(timestamp);
  },
};
