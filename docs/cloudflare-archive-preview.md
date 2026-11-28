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
