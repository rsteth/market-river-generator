# One-time R2 state bucket bootstrap

This separate Terraform root owns only the state bucket. It may initially use a protected local state copy because it manages no credential values. Plan before apply. If the bucket already exists, verify that it is the designated private state store before importing it; do not overwrite or adopt an unknown bucket.

Do not enable a public URL or custom domain. The runner's state access credential is a separate, bucket-only R2 key held in a protected secret store, not in this bootstrap state, application bindings, HCL or logs. Do not adopt the bootstrap token as the backend credential. Verify actual Terraform lock contention with two isolated clients using a disposable key before attempting to write the real state. Keep a secure copy of the bucket bootstrap state, or migrate it to an independently managed location; it is not the app state. Never put cloud bootstrap or backend credentials into a tracked file.

## Shared deployment entrypoint

Use `tf-run.sh ROOT ACCOUNT_ID STATE_KEY plan` (or a separately reviewed
`apply`) on an authorized runner. The runner injects the S3 credentials
for the private state bucket only, with an optional session token. The
entrypoint uses the current Wrangler login for Cloudflare API access unless
the runner already supplied its own deploy credential. These are two
different authorizations; the latter is never passed to an application.
Do not put backend credentials in Cloudflare runtime bindings or expect
Terraform to retrieve them from the stack it is about to initialize.

Use distinct state keys per stack/app/environment. Known keys:
`production-reader/terraform.tfstate`, `production-writer/terraform.tfstate`,
and `native-rehearsal/terraform.tfstate`. The same existing private
bucket is reusable by the operator; do not hand its umbrella credentials
to app runtimes, branches, or untrusted pull requests. The protected runner
credential source is an operational prerequisite, not created by its own
Terraform backend. The current migration is using the already-authorized
temporary state pair; unattended backend credential delivery is not yet
configured.

The versioned `seed_market_river_secret.py` migration reads the existing
AWS SSM SecureString only when passed `--apply`, writes it directly into
the shared Cloudflare Secrets Store, and verifies metadata without exposing
the value. No existing Secret Store item is overwritten. Terraform must
bind by secret name and store ID without taking the value as an input.
