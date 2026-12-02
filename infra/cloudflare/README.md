# Market River Terraform-only credential rehearsal

Mints one short-lived account token scoped to the existing market-river-archive bucket, derives the S3 credentials, and uploads a disabled, inactive version of the already-staged writer. There is no deployment, cron, route, production connection, container image update, or AWS change in this stack. The version references the existing container class.

Before any real apply:
1. Initialize a dedicated access-restricted encrypted remote S3 state key with locking, bucket/key/region via backend config. Do not use local state, application archive as state, saved production plan files, or verbose logs. Treat state and its history as secrets: the provider stores minted credentials. No credentials in HCL, tfvars, CLI arguments, Git or chat.
2. The operator needs Account API Tokens Edit and scoped Workers permissions. Supply the approved bootstrap credential through the provider environment. Existing Wrangler OAuth returned 403 for the token-management endpoint but 200 for Worker deployment reads; do not request another ordinary Wrangler login.
3. Set explicit future expires_on (RFC3339, less than 24 hours ahead) and account_id. Set r2_item_write_permission_group_id only after listing the account API token permission groups and checking the exact Workers R2 Storage Bucket Item Write entry and bucket scope. This read-only output is not a secret. Leave Replicate unset for rehearsal; Cloudflare cannot mint the Replicate token. It is optional and persists in state if entered.
4. Review a real plan before applying. Confirm only the rehearsal token and a new inactive version, and verify the current deployment remains unchanged. Mock tests cannot prove the actual Cloudflare container-backed version upload works. Check secret names only, then revoke the rehearsal token and verify revocation. Do not switch the live scheduler or use this short-lived token for production.
5. Reuse this pattern only after a real rehearsal. This is not adoption of the existing bucket, container, schedule, or DNS into Terraform. Import and review those separately.

Offline checks: terraform init -backend=false, terraform validate, terraform test. Tests use fake values and a mocked provider.
