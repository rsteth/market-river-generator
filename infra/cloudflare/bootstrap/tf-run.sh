#!/usr/bin/env bash
# Shared authenticated entrypoint. Runner provides only state-bucket S3 access.
set -euo pipefail
set +x
umask 077
if (( $# < 4 )); then
  printf '%s\n' 'usage: tf-run.sh ROOT ACCOUNT_ID STATE_KEY {plan|show|apply|output|state} [args...]' >&2
  exit 2
fi
root="$1"; account="$2"; key="$3"; op="$4"; shift 4
[[ "$account" =~ ^[a-f0-9]{32}$ && "$key" =~ ^[a-z0-9]+([-/][a-z0-9]+)*/terraform\.tfstate$ ]] || exit 2
case "$op" in plan|show|apply|output|state) ;; *) exit 2;; esac
: "${AWS_ACCESS_KEY_ID:?State-only S3 access ID must be provided by the deployment runner}"
: "${AWS_SECRET_ACCESS_KEY:?State-only S3 access secret must be provided by the deployment runner}"
unset AWS_SECURITY_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE AWS_CONFIG_FILE AWS_SHARED_CREDENTIALS_FILE AWS_ENDPOINT_URL AWS_ENDPOINT_URL_S3
unset TF_LOG TF_LOG_PATH TF_WORKSPACE TF_DATA_DIR TF_CLI_ARGS TF_CLI_ARGS_init TF_CLI_ARGS_apply TF_CLI_ARGS_plan
unset CLOUDFLARE_API_KEY CLOUDFLARE_EMAIL
export CLOUDFLARE_ACCOUNT_ID="$account" CI=true WRANGLER_SEND_METRICS=false
export AWS_DEFAULT_REGION=auto AWS_EC2_METADATA_DISABLED=true TF_IN_AUTOMATION=1 TF_INPUT=0
w="${WRANGLER_BIN:-wrangler}"
tf="${TERRAFORM_BIN:-terraform}"
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  export CLOUDFLARE_API_TOKEN="$("$w" auth token --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')"
fi
export TF_VAR_account_id="$account"
export TF_DATA_DIR
TF_DATA_DIR="$(mktemp -d)"
trap 'rm -rf -- "$TF_DATA_DIR"' EXIT
extra=()
if [[ -n "${MR_TF_PLUGIN_DIR:-}" ]]; then extra+=("-plugin-dir=$MR_TF_PLUGIN_DIR"); fi
"$tf" -chdir="$root" init -input=false -lockfile=readonly -no-color \
  -backend-config=bucket=market-river-tf-state -backend-config="key=$key" \
  -backend-config="endpoints={s3=\"https://$account.r2.cloudflarestorage.com\"}" ${extra[@]+"${extra[@]}"} >/dev/null
"$tf" -chdir="$root" "$op" "$@"

