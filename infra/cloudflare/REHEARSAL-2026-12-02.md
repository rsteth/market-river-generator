# R2 state bootstrap rehearsal, December 2, 2026

- Terraform created market-river-tf-state. Cloudflare API readback confirmed the bucket exists, the managed public URL is off, and there are no custom domains. Bootstrap state records only bucket metadata and is ignored by Git.
- Cloudflare accepted a temporary backend credential scoped to that bucket. The first Terraform test client's init failed at S3 ListObjectsV2 while listing workspace prefix env:/. The safe captured diagnostic did not include the underlying S3 response code; do not infer token propagation, permissions, or an unsupported API operation from that line alone.
- No lock acquisition, real writer state apply, new writer version, or new writer credential was reached. The existing version 94c5d3fd-dbe9-4303-872f-702149e27562 remained at 100% and the writer still had zero schedules. No AWS, feed or Replicate mutations were attempted.
- Temporary backend credential and bootstrap credential were revoked and verified; the dedicated local Keychain entry was removed.

For the next authorized attempt: verify the intended existing bucket and local Terraform bootstrap state rather than recreating it. Before terraform init, run a standalone signed ListObjectsV2 for the bucket root and then the configured workspace prefix; preserve the exact non-secret status and error code. Do not log headers, credential values or state. Only after both pass, run the two-client lock contention/readback check on a disposable state key. Stop before any secret-bearing apply if a gate fails. Never broaden the policy or disable locking to get a green test.

## 21:39 UTC retry

The existing private bucket and absent schedules passed preflight. A new two-hour account token was minted with exactly the bucket-item write permission group and the dedicated state bucket resource. After deriving the S3 credential using the documented SHA-256 method, a standalone path-style S3 ListObjectsV2 against the bucket root returned service code Unauthorized. The env:/ request and Terraform lock/apply stages were not reached. No conclusion about whether the cause was derivation, provisioning/propagation, or S3 authorization. A dashboard-issued R2 object credential scoped only to the state bucket is the next diagnostic control; verify it on the root and env:/ before any Terraform apply. Verified both retry credentials revoked, bootstrap entry removed, production deployment unchanged, and zero writer schedules.

## Scoped dashboard credential and two-client lock test

The dashboard-issued credential was initially scoped to the archive bucket. Changing the bucket to market-river-tf-state restored signed root and env:/ listings and Terraform init, but both the ordinary PutObject and Terraform lock write still returned AccessDenied. After setting Object Read & Write on the state bucket only, those credentials passed the disposable state rehearsal with Terraform 1.13.5 and the same backend settings as the writer root. One client held a real R2 .tflock object; the other was refused, then reacquired and released the lock after the first client completed and read back the expected state marker. The test state was removed and the final listing verified neither state nor lock remained. No writer configuration, archive, AWS, feed, or Replicate change was attempted.

## Cutover preflight and archive reader

- Refreshed AWS session: four AWS schedules (open, midday, close, watchdog) were enabled, with zero running ECS tasks at the observed preflight. AWS task definition revision 8 declares the Replicate binding; the deployed Cloudflare writer declared zero secret bindings and had no cron.
- Reconciled 54 complete/publicly referenced image and metadata objects and nine recent paid-run claims into the private archive. Each was read back byte-for-byte. AWS and R2 already had identical active prompt pointers and the hash-verified template. Promoted the private atomic feed pair to 2026-12-02T21:20:31.033385Z after verifying all referenced objects; exact pair readback passed.
- A separate read-only archive Worker was created and deployed by Terraform with state at production-reader/terraform.tfstate. At https://market-river-archive.robin-stethem.workers.dev both feed views matched the AWS December 2 revision and all 54 referenced assets passed checks (image bytes exact, metadata matched after intentional URL rewrites). Private prompt, pair and claim paths returned 404; writes returned 405.
- Site change is a separate local commit 77fc889, tested but not pushed. AWS remains the writer and stethem.com remains on its existing origin. The production Cloudflare writer Terraform root is validated/mocked only, not applied; use a distinct backend key and the dedicated archive-only credential, never the state-bucket credential. For a final fence, re-check active AWS tasks and reconcile any later feed/claims again before arming Cloudflare.

## Native writer ownership cutover

- Shared Wrangler/Terraform bootstrap worked for the Market River reader, writer,
  native scratch, Gather Motion synthetic storage, and Reads synthetic storage
  with separate locked state keys. No new credential was created or pasted.
- Existing Replicate SSM value was transferred directly to the account's
  Workers-scoped Secrets Store. Active metadata verified; no value in Git,
  shell output, or new Terraform state. Production references the secret and
  scopes storage with the native R2 binding. The original SSM value was retained.
- Native runtime 7ad7320 image digest and prepared Worker version are pinned in
  the production release inputs. Direct digest synthetic run failed during
  startup; the Wrangler-prepared named-image run passed both phases, including
  a fresh container, paired-feed conditions, and duplicate-claim protection.
  Scratch cron disarmed and verified empty. No manual paid render was started.
- Paused only the four existing AWS schedules with a verified exact-state
  Terraform plan against the accepted AWS source. Read back four DISABLED
  schedules and zero active ECS tasks, then confirmed both final manifest views
  and all three December 2 paid claims matched Cloudflare private R2.
- Applied only the Cloudflare cron update and read back all three groups with
  the prepared native version at 100% and the public writer surface off.
  First real scheduled render after cutover was not yet observed. Gather
  Motion and Reads production sites/databases remain on AWS.
