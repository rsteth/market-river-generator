# Cloudflare archive preview

This Worker serves a frozen copy of public S3 feed objects for integration
testing. It has no R2 access, cron or renderer. It is not the production feed.
The preview rewrites public URLs to its own origin because the current homepage
checks that a manifest's images come from the configured feed origin.

Build from fresh, already public source objects:

```sh
python3 scripts/export_public_preview.py edge/snapshot > /tmp/market-river-preview-checksums.json
node --test tests/edge/preview.test.mjs
wrangler deploy --dry-run --config edge/wrangler.preview.jsonc
```

The export refuses an existing destination. Snapshot bytes stay outside git.
After deploying the isolated preview, verify the two JSON feeds and image and
metadata links, and verify that private paths and non-read methods are rejected.
Test both the homepage cover and the Market River gallery on a copy of the
site by changing the origin in both scripts. Do not point the production
site to this frozen copy.

Full cutover requires R2 provisioning, authenticated S3 current/versioned
inventory, verified checksummed copy, the container build and test, a
production host with both current manifests, and an exclusive paid writer.
Old S3 dates may be recoverable from versions depending on delete markers
and lifecycle age; never present a partial weather set as complete.

Once the account's R2 is active, seed the private preview bucket from the
validated public snapshot before deploying `edge/wrangler.r2-preview.jsonc`.
This binds only R2; its HTTP checks cannot accidentally pass via the static
assets. For the full S3 archive, run `scripts/inventory_s3_archive.py` with
the owning AWS profile and bucket. It lists versions but never downloads,
restores or modifies them. Treat its complete-group count as an estimate
pending per-object get, manifest reconstruction and restore verification.

## Transfer and production gates

1. Freeze the inventory, not the AWS writer, for the initial copy. Capture
   current keys and version IDs, then validate exactly three image and three
   metadata objects for each date/slot/run. Fetch by version ID and check
   lengths and SHA-256 on the destination. Keep the full archive privately
   bound until pagination, known-old snapshots and retention are verified.
   Reconcile the delta again only after fencing the old paid writer.
2. Capture active prompt pointers and their hash-verified templates along
   with scheduler, approvals, and the source AWS rollback state. Copy
   production secrets only through an approved secret-store path. Do not
   ship them in preview assets, command output or images.
3. Package a scale-to-zero Container and keep the NYSE and same-day data
   checks. Use a separate synthetic fixture and a distinct storage
   namespace for the weekend test. For a paid smoke, render at most one
   three-weather set in that namespace. Retry explicit creation 429 only.
   No retries that could recreate a prediction already accepted upstream.
4. Production publication must stage all three variants and then commit
   latest/recent as a single revision. Serve the existing paths for the
   homepage and gallery. Preview completeness is not evidence of live
   scheduled rendering. Test both site surfaces with a stable feed origin.
5. Disable the AWS paid writer before arming the Cloudflare writer. Carry
   forward the same-session claim fence so rollback cannot double-spend.
   Keep the old site origin available until live publish/readback passes.

### Portfolio readback at cutover

- Change the feed constants and bump query versions together on the homepage
  (`market-river-cover.js`) and the gallery (`script.js`). Retain same-origin
  image validation in the cover instead of weakening it for old S3 links.
- Check HTTP status, JSON content type, parsed items and the rewritten image and
  metadata URLs in **both** manifests. Confirm that the public reader exposes
  only the two feed views, not its backing revision object.
- In fresh and previously primed browser contexts, confirm that the actual
  homepage cover decodes from the new origin, gallery images load from it, and
  an opened metadata link returns JSON there. A static cover or functioning
  legacy gallery image can look healthy while failing cutover.
- On staging, explicitly test recent-manifest 404 fallback. Treat a 200 HTML
  response as a failure even though the fetch succeeded; that fallback is not a
  substitute for verifying both JSON feeds.

### AWS rollback readback

- A paused AWS writer does not preserve its public image links indefinitely.
  S3 lifecycle rules expire current `images/` and `metadata/` objects after
  30 days by default, but do not expire current `manifests/` objects. Base
  the remaining rollback window on the dates of the linked objects, not on
  the day the AWS schedule was paused. A frozen feed can still return 200
  after those links have stopped working.
- Before repointing the site to S3, validate both AWS JSON manifests and
  run the same browser checks against the AWS origin: decode the actual
  homepage cover, load the gallery, and open the metadata for the verified
  image. Sample the oldest items still advertised in the recent feed, too.
  Disable cache or use a fresh context so cached assets cannot mask errors.
- Do not rely on adding a `versionId` to a public URL: the public bucket
  policy grants `s3:GetObject`, not `s3:GetObjectVersion`. If linked objects
  are missing, leave the current site origin in place until a verified
  readback succeeds. Use the checksummed private R2 archive for recovery if
  needed, and keep the same-session paid-writer fence in place.

### AWS fence in Terraform

Use the AWS root's `enable_aws_market_writer=false` for the migration fence.
It disables the three paid schedule resources and the AWS-only watchdog
schedule (if present) without removing them. Review the actual plan against
the live AWS state; isolate any unrelated updates before applying the fence.
Disabling schedules does not stop an ECS task that is already running. Verify
the schedules are disabled, wait for any publisher tasks to finish, and
reconcile the final manifest, active prompt and same-session claims before
enabling the Cloudflare writer. Reverting the flag is only one part of
rollback: first disarm Cloudflare, reconcile claims, and verify AWS feeds.
