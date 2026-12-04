# Market River publication watchdog

This is a **separate, read-only watchdog**, not an amendment to the render
schedule. Its only service binding reaches the deployed reader. It has no
R2, writer, Containers, or Secrets Store binding and calls neither market
data nor Replicate. The watchdog's SQLite Durable Object stores only its
own verdicts, proof hashes and alert outbox records. No new public
hostname, preview URL, route, queue, or change to either existing Worker.

## What counts as published

The compiler combines the writer's Pacific candidates with its pinned NYSE
session predicate (including shortened days) and computes the same
deterministic session-date/slot/full-weather run IDs. Cron observes the due
slot at +35 minutes and retries read-only at five-minute intervals. At +45
minutes without proof it stores one terminal result and one durable alert ID
per New York date and slot. It can catch up until +100 minutes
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

### Alert persistence and delivery

At +45 minutes a missing slot and its pending alert are written in the same
watchdog SQLite transaction. Calendar-health alerts use the same path.
Every eligible five-minute weekday tick drains up to eight pending alerts,
including quiet ticks when no slot is due. If the runtime stops after the
verdict commit or submission throws, the next available tick retries from
the original event. A pause in watchdog scheduling postpones that sweep; an
independent heartbeat is still needed to detect a complete watchdog outage.

There is one canonical alert ID per slot, not a guarantee of one transport
submission. A failure after a sink accepts the alert but before the watchdog
commits that acknowledgement can replay the same payload and `alertId`.
Configure a sink to de-duplicate on `alertId` before sending notifications.
The current implementation submits `market_river_publication_alert` and
`market_river_watchdog_health` to Workers logging. A durable receipt with
`boundary: worker_log_call_returned` proves only that the log call returned.
It **does not** prove Cloudflare ingested the event or any destination received
it. The original verdict remains in private SQLite alongside the receipt and
`externalDelivery: unverified`; a successful call does not erase that audit
evidence. `market_river_outbox_retry` is diagnostic, not a page.

**Hosted acceptance, not yet run:** In an isolated scratch watchdog with
only a synthetic archive and an approved, non-production test sink that
cannot trigger generation, force a runtime stop (1) after the verdict and
pending row commit but before logging, and (2) after the sink accepts but
before acknowledgement is recorded. Restart and drive the next quiet
tick. Verify the transaction and pending rows in scratch, confirm the
expected structured alert by `alertId` in Workers Logs, and separately
observe the sink's receipt for that same ID and one deduplicated action.
Check an unavailable sink retains pending work and recovers after restart.
Do not infer delivery, retention, or integration support from the local
Terraform test. Do not enable operator paging until the full destination
test and a paging/receipt reconciliation procedure both pass. Do not re-use
pre-outbox scratch state; it can contain verdicts without an outbox record.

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
   the first eligible proof event. Pending outbox items survive a disarm.
   To back it out, set `enable_schedule=false`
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
