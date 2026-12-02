# One-time R2 state bucket bootstrap

This separate Terraform root owns only the state bucket. It may initially use a protected local state copy because it manages no credential values. Plan before apply. If the bucket already exists, verify that it is the designated private state store before importing it; do not overwrite or adopt an unknown bucket.

Do not enable a public URL or custom domain. The runner's state access credential is a separate, bucket-only R2 key held in a protected secret store, not in this bootstrap state, application bindings, HCL or logs. Do not adopt the bootstrap token as the backend credential. Verify actual Terraform lock contention with two isolated clients using a disposable key before attempting to write the real state. Keep a secure copy of the bucket bootstrap state, or migrate it to an independently managed location; it is not the app state. Never put cloud bootstrap or backend credentials into a tracked file.
