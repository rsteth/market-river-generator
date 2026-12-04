# Market River publication watchdog

This is a **separate, read-only watchdog**, not an amendment to the render
schedule. Its only service binding reaches the deployed reader. It has no
R2, writer, Containers, or Secrets Store binding and calls neither market
data nor Replicate. The watchdog's SQLite Durable Object stores only its
own de-duplication decisions and successful proof hashes. No new public
hostname, preview URL, route, queue, or change to either existing Worker.

## What counts as published

The compiler combines the writer's Pacific candidates with its pinned NYSE
session predicate (including shortened days) and computes the same
deterministic session-date/slot/full-weather run IDs. Cron observes the due
slot at +35 minutes and retries read-only at five-minute intervals. At +45
minutes without proof it stores one terminal result and emits one structured
error event per New York date and slot. It can catch up until +100 minutes
if individual watchdog invocations were delayed, but cannot prove an exact
publication timestamp between observations. A transport error and an absent
publication retain distinct reasons. An alert is not an instruction to
delete a generation claim or pay for a replacement.

Proof requires that both manifest views contain the same exact three weather
variants for that run, within the writer start window, and that all three
metadata records and images resolve at the expected archive paths. The
metadata must name the corresponding weather, IDs, timestamps and object
keys. The image must have a supported signature and agree with the expected
image digest if one is supplied; the deployed writer does not yet supply
one. Observed SHA-256s prove which bytes the watchdog observed, not their
original integrity or which scheduler issued the run. This is not a browser
or CDN availability probe. Worst case per proof attempt: 8 archive GETs,
512 KiB per JSON, 4 MiB per image, an 8-second request timeout signal, and
sequential asset verification. Paid generation is never on the retry path.

The operator event is `market_river_publication_alert` with a stable
`alertId`. Filter Workers Logs for that event and
`market_river_watchdog_health`. Transactional deduplication prevents a replay
from emitting a second error; successful transaction followed by process
failure could prevent the corresponding log from reaching a sink. Logs
are **not** a configured pager. Before relying on push notifications, connect
an approved sink and verify delivery and deduplication on a synthetic failure.
An independent heartbeat monitor is needed to detect a complete watchdog
outage (no invocation for the entire catch-up window).

## Stage and arm separately

The production backend key is `production-watchdog/terraform.tfstate` in the
existing private Cloudflare R2 backend, not the writer or reader state key.
Use the normal scoped bootstrap and encrypted/locked state; no provider
tokens or raw values are needed by the watchdog. **Do not use the abbreviated
test calendar for a deployed plan.**

1. Choose a Pacific start date on or before activation and an exclusive
   end date roughly 3–12 months later. Run in the pinned project environment
   and retain the artifact and printed SHA in the release record:
   ```sh
   python -m scripts.build_watchdog_calendar --start YYYY-MM-DD --end YYYY-MM-DD --output /private/working/path/market-nyse.json
   shasum -a 256 /private/working/path/market-nyse.json
   ```
   Cross-check an ordinary day, a weekend, the next applicable holiday/early
   close and both sides of DST against the exchange schedule; the compiler is
   static and cannot predict emergency closures. Set Terraform variables
   `account_id`, `calendar_path`, `calendar_sha256`, and
   `observe_not_before` (planned start in UTC; prevents retroactive alerts;
   preserve on calendar renewal). The armed plan rejects less than 21 days of
   remaining calendar coverage. Renew when `calendar_renewal_due` fires
   (21 days before expiry) with overlap covering the transition then verify
   next slot. Once expired the watchdog sends `calendar_expired` and does
   **not** guess trading days or page on purported missing photos; before
   its first coverage it sends `calendar_not_started`.
2. With `enable_schedule=false`, save/review/apply only the dedicated watchdog
   plan. Verify the deployed resource has no public ingress and its bindings
   are just the archive reader, deduplication DO and non-secret settings.
   Rehearse in a private scratch account or deployment using synthetic archive
   responses and a notification sink that cannot reach production or Replicate.
   Verify one complete set, one late/missing alert under retry, one closed slot,
   one early close, and zero writer/provider invocations. Confirm the service
   binding and SHA/body checks work under actual Workerd/Cloudflare limits;
   mocked plans are not hosted proof.
3. After approval and rehearsal, use the *same* inputs and
   `enable_schedule=true`, review the saved plan for exactly one cron change
   (`*/5 * * * MON-FRI`), apply only that plan, and read back the schedule and
   the first eligible proof event. To back it out, set `enable_schedule=false`
   and read back an empty watchdog schedule; no effect on AWS or Cloudflare
   image writers. Disarm this watchdog before a planned multi-slot writer
   outage/rollback so it does not page for intentionally absent images.

## Separate follow-up: resumable variant production

This change does not touch paid retry semantics, writer version, or R2
publisher. Before enabling any resumption, design a durable date/slot ledger
with each variant moving through `not_started → dispatch_uncertain →
accepted(provider_id) → staged(digest)`; mark the slot publicly complete
only when all six paths can be verified and atomically published. Never
redispatch `dispatch_uncertain` without explicit reconciliation. Existing
slot-only legacy claims stay immutable and **held**, never interpreted as
`not_started`; use a forward-only cutover after reconciling claims and
retaining rollback. Test crash points before creation, after provider accept,
after object put and before/after the manifest CAS with an offline fake
provider before proposing a separate production writer release.
