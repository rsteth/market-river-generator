import { DurableObject } from "cloudflare:workers";
import calendar from "./watchdog-calendar.mjs";
import { checkSlot, MINUTE, planTick, recordOnce } from "./publication-verifier.mjs";

export class WatchdogState extends DurableObject {
  async inspect(timestamp) {
    const plan = planTick(calendar, timestamp, this.env.OBSERVE_NOT_BEFORE);
    if (plan.issue) {
      const event = {
        event: "market_river_watchdog_health",
        alertId: "market-river:watchdog:" + plan.issue + ":" + calendar.endAt,
        status: plan.issue,
        coverageEnds: calendar.endAt,
        next: "Rebuild from the writer's pinned NYSE calendar and deploy overlapping coverage.",
      };
      if (await recordOnce(this.ctx.storage, event.alertId, event)) console.error(JSON.stringify(event));
    }
    for (const target of plan.targets) {
      await checkSlot(this.ctx.storage, this.env.ARCHIVE_READER, this.env.ARCHIVE_ORIGIN, target, Date.now());
    }
  }
}

export default {
  fetch() { return new Response(null, { status: 404 }); },
  async scheduled(event, env) {
    const timestamp = Date.now();
    // Retries and modest delays may still observe a due slot, but a stale
    // invocation cannot synthesize old alerts or override calendar coverage.
    if (timestamp < event.scheduledTime || timestamp - event.scheduledTime > 15 * MINUTE) return;
    const plan = planTick(calendar, timestamp, env.OBSERVE_NOT_BEFORE);
    if (!plan.issue && plan.targets.length === 0) return;
    await env.WD_STATE.getByName("publication").inspect(timestamp);
  },
};
