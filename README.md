# market-river-generator

Small scheduled Python worker that turns simple market data into a symbolic "river city" image prompt, writes an image artifact, stores metadata in S3, and updates `manifests/latest.json` for a website to read.

## What It Does

The app runs three weekday slots:

- `open`: 6:45 AM America/Los_Angeles
- `midday`: 10:15 AM America/Los_Angeles
- `close`: 20 minutes after the NYSE close (1:20 PM Pacific on regular days, 10:20 AM on standard early closes)

Each run fetches recent market data for `SPY`, `QQQ`, and `^VIX` using `yfinance`, derives a compact visual state, loads the active prompt template from S3, generates sunny, cloudy, and rainy weather variants by default, uploads artifacts and metadata, then updates `manifests/latest.json` last. Set `IMAGE_PROVIDER=fal` or `IMAGE_PROVIDER=replicate` to generate real images.

## Data Flow

1. EventBridge Scheduler starts an ECS Fargate task.
2. The schedule passes `TASK_INPUT_JSON`, for example `{"slot":"open"}`.
3. `app.main` fetches market data and normalizes it.
4. `state.py` maps market and volatility moods to compact visual state.
5. `prompt_registry.py` loads the active S3 prompt template, then `prompts.py` fills it with weather, time-of-day, and market-condition modules for each requested weather variant.
6. `image_model.py` uses `IMAGE_PROVIDER=mock` by default, or a real provider such as `fal` or `replicate`.
7. `publish.py` writes image, metadata, and finally `manifests/latest.json`.

If market data is unusable, the app writes failure metadata under `failures/` when possible and does not update `latest.json`.

## Local Setup

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

For local-only runs, you may leave `S3_BUCKET` empty in `.env`. The app then writes to `runs/published/`.

Run a slot:

```bash
python -m app.main --slot open
python -m app.main --slot midday
python -m app.main --slot close
python -m app.main --slot open --weather rainy
```

When no weather is provided, the app generates all three variants: `sunny`, `cloudy`, and `rainy`. Pass `--weather sunny`, `--weather cloudy`, or `--weather rainy` to generate only one variant.

Or use `TASK_INPUT_JSON`:

```bash
TASK_INPUT_JSON='{"slot":"open","weather":"cloudy"}' python -m app.main
```

## Configuration

Environment variables:

- `APP_NAME`: defaults to `market-river-generator`
- `AWS_REGION`: defaults to `us-east-1`
- `S3_BUCKET`: required for S3 publishing
- `PUBLIC_BASE_URL`: optional URL prefix, for example CloudFront
- `IMAGE_PROVIDER`: `mock`, `none`, `future`, `fal`, or `replicate`
- `FAL_KEY`: fal.ai API key, required when `IMAGE_PROVIDER=fal`
- `FAL_MODEL`: defaults to `fal-ai/flux/schnell`
- `FAL_IMAGE_SIZE`: defaults to `square_hd`
- `FAL_OUTPUT_FORMAT`: `jpeg` or `png`, defaults to `jpeg`
- `FAL_NUM_INFERENCE_STEPS`: defaults to `4`
- `FAL_ACCELERATION`: `none`, `regular`, or `high`; defaults to `none`
- `FAL_ENABLE_SAFETY_CHECKER`: defaults to `true`
- `REPLICATE_API_TOKEN`: Replicate API token, required when `IMAGE_PROVIDER=replicate`
- `REPLICATE_MODEL`: defaults to `black-forest-labs/flux-2-pro`
- `REPLICATE_ASPECT_RATIO`: defaults to `1:1`
- `REPLICATE_RESOLUTION`: defaults to `1 MP`
- `REPLICATE_OUTPUT_FORMAT`: defaults to `webp`
- `REPLICATE_OUTPUT_QUALITY`: defaults to `88`
- `REPLICATE_SAFETY_TOLERANCE`: defaults to `2`
- `REPLICATE_SEED`: optional integer seed for reproducible generations
- `PROMPT_ACTIVE_KEY`: S3 key for the active prompt pointer; defaults to `prompts/river_city/active.json`
- `ALLOW_BUNDLED_PROMPT_FALLBACK`: defaults to `false`; when `S3_BUCKET` is set, keep this false so failed prompt registry loads fail closed
- `MARKET_DATA_MAX_AGE_HOURS`: maximum age for usable SPY/QQQ daily data; defaults to `120`
- `OUTPUT_DIR`: defaults to `runs` locally and `/tmp/market-river-generator` in Docker
- `WEATHER_CONDITION`: `sunny`, `cloudy`, `rainy`, or `all`; defaults to `all`
- `TASK_INPUT_JSON`: optional JSON input with `slot` and `weather`

## fal.ai Setup

Create an API key in the fal dashboard, then run locally with:

```bash
FAL_KEY="your-fal-key" IMAGE_PROVIDER=fal python -m app.main --slot open
```

For ECS, store the key in SSM Parameter Store as a SecureString, then pass its ARN to Terraform:

```bash
aws ssm put-parameter \
  --name /your/parameter/name \
  --type SecureString \
  --value "your-fal-key" \
  --overwrite \
  --profile market-river \
  --region us-east-1
```

```hcl
image_provider            = "fal"
fal_key_ssm_parameter_arn = "replace-with-your-fal-key-ssm-parameter-arn"
```

If the parameter uses a customer-managed KMS key, also grant the ECS task execution role `kms:Decrypt` for that key.

Local `.env` values are not automatically copied into ECS. Terraform passes the non-secret runtime configuration into the task definition, and `FAL_KEY` is injected only when `fal_key_ssm_parameter_arn` is set.

## Replicate Setup

Create an API token in Replicate, then run locally with:

```bash
REPLICATE_API_TOKEN="your-replicate-token" IMAGE_PROVIDER=replicate python -m app.main --slot open
```

The default Replicate model is `black-forest-labs/flux-2-pro`.

For ECS, store the token in SSM Parameter Store as a SecureString, then pass its ARN to Terraform:

```bash
aws ssm put-parameter \
  --name /your/parameter/name \
  --type SecureString \
  --value "your-replicate-token" \
  --overwrite \
  --profile market-river \
  --region us-east-1
```

```hcl
image_provider                        = "replicate"
replicate_api_token_ssm_parameter_arn = "replace-with-your-replicate-token-ssm-parameter-arn"
replicate_model                       = "black-forest-labs/flux-2-pro"
replicate_aspect_ratio                = "1:1"
replicate_resolution                  = "1 MP"
replicate_output_format               = "webp"
```

If the parameter uses a customer-managed KMS key, also grant the ECS task execution role `kms:Decrypt` for that key.

Local `.env` values are not automatically copied into ECS. Terraform passes the non-secret runtime configuration into the task definition, and `REPLICATE_API_TOKEN` is injected only when `replicate_api_token_ssm_parameter_arn` is set.

## Docker

```bash
make docker-build
make docker-run-open
make docker-run-midday
make docker-run-close
```

The Docker run targets expect `.env` to exist.

## Terraform Deploy

Terraform lives in `infra/`.

```bash
aws login --profile market-river --region us-east-1
make tf-init
make tf-plan
make tf-apply
```

Defaults:

- AWS region: `us-east-1`
- AWS profile: `market-river`
- Bucket: account-scoped default, or `bucket_name` if provided
- CPU/memory: `256` / `512`
- CPU architecture: `ARM64`
- Log retention: 7 days
- ECR retention: last 3 container images
- S3 generated artifact retention: 30 days for `images/`, `metadata/`, and `failures/`
- S3 manifest retention: current `manifests/latest.json` is retained; old versions expire after 30 days
- Network: minimal public VPC and two public subnets unless `vpc_id` and `public_subnet_ids` are provided
- Public read: enabled for `images/`, `metadata/`, and `manifests/` so a website can read generated objects directly

Override values with a local `infra/terraform.tfvars` file. This file is ignored by git so account-specific deployment choices do not get accidentally committed; use `infra/terraform.tfvars.example` as the template.

```hcl
bucket_name      = "your-unique-bucket-name"
image_tag        = "latest"
public_base_url  = "https://your-cloudfront-domain.example"
cpu_architecture = "ARM64"
ecr_max_image_count = 3
generated_artifact_retention_days = 30
noncurrent_version_retention_days = 30
image_provider = "replicate"
replicate_api_token_ssm_parameter_arn = "replace-with-your-replicate-token-ssm-parameter-arn"
fal_image_size = "square_hd"
replicate_aspect_ratio = "1:1"
prompt_active_key = "prompts/river_city/active.json"
allow_bundled_prompt_fallback = false
```

To use an existing VPC later:

```hcl
vpc_id            = "vpc-..."
public_subnet_ids = ["subnet-...", "subnet-..."]
```

## Security And Frontend Compatibility

Security settings preserve public GET/HEAD access and CORS for `images/`, `metadata/`, and
`manifests/`, including published prompt data. S3 requires HTTPS; frontend asset and feed
URLs must use `https://`. The worker can read prompt templates but cannot publish or
promote them; run the prompt registry commands with your deployment credentials.

Provider image downloads require HTTPS on `fal.media` (including subdomains),
`replicate.delivery` (including subdomains), or `delivery.replicate.com` (including
subdomains), as appropriate for the provider. Every redirect is checked, with at most
five redirects and a 50 MiB download limit. The container runs as a non-root user and
writes output to `/tmp/market-river-generator` by default. Custom output mounts must
be writable by UID/GID 10001.

Apply Terraform and rebuild/push the container to deploy these settings. Public object
paths and JSON formats stay the same.

## Build And Push To ECR

After `terraform apply`, get the ECR URL:

```bash
terraform -chdir=infra output -raw ecr_repository_url
```

Then:

```bash
make docker-build
make ecr-login
make docker-push ECR_REPOSITORY_URL=$(terraform -chdir=infra output -raw ecr_repository_url)
```

Or build, authenticate, tag, and push in one step:

```bash
make docker-release
```

If you push a new tag, set `image_tag` in Terraform and apply again so the task definition points at it.

Application code changes also require rebuilding and pushing the container (`make docker-release`). Terraform alone does not update the code inside an existing image. Scheduled Fargate tasks using `latest` pull the updated image when they next start.

## Prompt Registry

Prompt templates are edited in the repo and promoted through S3. ECS reads `prompts/river_city/active.json`, which points at an immutable versioned template object under `prompts/river_city/versions/`.

Validate the local prompt:

```bash
make prompt-validate
```

Publish a versioned template object:

```bash
make prompt-publish PROMPT_FILE=prompts/river_city_v0.2.txt PROMPT_VERSION=river_city_v0.2
```

Promote that version by updating the active pointer:

```bash
make prompt-promote PROMPT_VERSION=river_city_v0.2 PROMPT_NOTES="Adds Vancouver and Tokyo modern city anchor"
```

Inspect the active pointer:

```bash
make prompt-active
```

Each generated metadata record stores the active pointer key, template object key, template SHA-256, rendered provider prompt, and rendered prompt SHA-256. Local runs with no `S3_BUCKET` use the bundled prompt file.

## Manual ECS Run

Export values from Terraform outputs:

```bash
export ECS_CLUSTER_NAME=$(terraform -chdir=infra output -raw ecs_cluster_name)
export ECS_TASK_DEFINITION_ARN=$(terraform -chdir=infra output -raw task_definition_arn)
export ECS_SECURITY_GROUP_ID=$(terraform -chdir=infra output -raw task_security_group_id)
export ECS_SUBNET_IDS=$(terraform -chdir=infra output -json public_subnet_ids | jq -r 'join(",")')
make run-task-open
```

The Makefile command passes `TASK_INPUT_JSON={"slot":"open"}` through ECS container overrides.

## Logs

The task logs to:

```text
/ecs/market-river-generator
```

Inspect recent logs:

```bash
aws logs describe-log-streams --log-group-name /ecs/market-river-generator --order-by LastEventTime --descending --max-items 5
aws logs tail /ecs/market-river-generator --follow
```

Logs are JSON and include run correlation fields such as `run_id`, `slot`, `weather`, `provider`, `schedule_name`,
`schedule_slot`, and, on ECS, `ecs_task_arn`. Pipeline stage logs include timings such as `market_fetch_ms`,
`prompt_load_ms`, `prompt_compose_ms`, `image_generation_ms`, `publish_ms`, and `manifest_publish_ms`.

Terraform creates CloudWatch metric filters for error logs and per-slot successful manifest publishes. Set
`alarm_actions` to SNS topic ARNs to receive notifications for failed runs or missing per-slot success logs.

## S3 Layout

Successful runs:

```text
images/YYYY/MM/DD/{slot}-{run_id}.{svg|jpg|png|webp}
metadata/YYYY/MM/DD/{slot}-{run_id}.json
pipeline-runs/YYYY/MM/DD/{slot}-{run_id}.json
manifests/latest.json
manifests/recent.json
prompts/river_city/active.json
prompts/river_city/versions/{version}.txt
```

Failures:

```text
failures/YYYY/MM/DD/{slot}-{run_id}.json
```

`latest.json` is updated only after image and metadata writes complete. It is the current homepage feed: existing manifest items for other slots are preserved, and the item for the same slot and weather is replaced even if it is from an earlier date. New weather-aware items remove old legacy slot-only items for the same slot.

`recent.json` is the multi-day feed for archive/about views. It replaces only the exact date, slot, and weather record, then retains the newest 9 snapshot groups where a snapshot group is one date plus one slot. Because each snapshot group can contain sunny, cloudy, and rainy variants, the feed can contain up to 27 raw records while representing 9 visible snapshots.

To recover this feed from retained metadata, preview a backfill with:

```bash
eval "$(aws configure export-credentials --profile market-river --region us-east-1 --format env)"
.venv/bin/python scripts/backfill_history.py --bucket YOUR_BUCKET --output /tmp/recent-preview.json
```

Review the preview, then repeat with `--apply` to publish. The script selects the newest nine snapshot groups, checks that their images exist, and uses a conditional write to avoid overwriting a concurrently updated feed. It leaves `latest.json` unchanged. Metadata and images older than the configured retention period cannot be recovered by this backfill.

Each manifest item includes the explicit `slot`, `weather`, `created_at`, `run_id`, image and metadata URLs, market moods, prompt registry metadata, the exact provider prompt, a SHA-256 `prompt.hash`, and selected model parameters. The linked metadata JSON also stores the separated positive and negative prompt fields, raw market snapshot, and derived visual state for deeper audits.

The scheduled ECS jobs run Monday through Friday only in the `America/Los_Angeles` timezone:

- `open`: 6:45 AM
- `midday`: 10:15 AM
- `close`: 10:20 AM and 1:20 PM candidate starts; only the one 20 minutes after the exchange close proceeds

There is no weekend schedule. On weekdays, the worker uses the pinned NYSE core-hours calendar before any market fetch, image generation or publication. One of the two close task starts exits without fetching or spending on image generation. Closed days skip all starts. Open and midday must be inside the intended and actual session. On a standard early close such as the Friday after Thanksgiving, the early close candidate proceeds and midday skips. The watchdog raises an alarm if neither candidate matches an otherwise open session; a new type of exchange closing hour requires a schedule update.

The intended timestamp comes from the Scheduler `SCHEDULED_AT` context override; it is required on scheduled runs. Session dates use America/New_York. Live manual runs use their start time and obey the calendar too. Scheduled work may start up to 20 minutes late. Manual close runs must still wait at least 10 minutes after the bell. Both scheduled and manual close runs require valid same-session daily bars from **both** SPY and QQQ and make up to six data-only attempts, a minute apart when the deadline allows. A daily bar's date is not independent proof of exchange-certified closing values.

Before a paid provider call, the worker atomically claims the exchange date and slot with a private S3 create-only object in `generation-claims/`, across weather selections and task attempts. Paid generation requires S3. An existing claim prevents a second paid submit, including after an ambiguous provider failure. This deliberately favors preventing double spend over automatic recovery for interrupted slots; an operator must check provider output and publication history before recovering one. Keep claims private. The worker can list object names under its existing bucket permission, but cannot read or delete claim objects. Expected calendar skips emit the separate `SlotCalendarSkip-<slot>` metric and do not count as completed publishes. The publication watchdog checks both close starts separately and reports one result for the logical close slot; a skip cannot hide a missed or failed eligible run.

## Swapping Data Or Image Providers

To replace `yfinance`, keep `fetch_market_snapshot()` returning the normalized shape used by `state.py`. That isolates future market data provider changes to `app/market.py`.

To add another real image model, implement a provider in `app/image_model.py` that returns `GeneratedImage`, then select it with `IMAGE_PROVIDER`. The current real providers are `fal`, which uses `fal-client`, and `replicate`, which uses Replicate's Python client. Provider-specific settings stay inside the provider implementations; publishing code only receives a `GeneratedImage`.

## Assumptions

- The MVP uses direct S3 object URLs unless `PUBLIC_BASE_URL` is provided.
- Terraform enables public read for generated website-facing objects by default. Set `enable_public_read = false` if you will serve through CloudFront or another authenticated path.
- The worker is scheduled with EventBridge Scheduler, not an ECS Service.
- Public subnets with `assign_public_ip = true` are used to avoid NAT Gateway cost.
- The mock provider creates SVG artifacts, not real generated images.
