# Non-secret release pins. Runtime values are not Terraform inputs.
container_image            = "registry.cloudflare.com/60612f83cd866effa469e3c2ca77acf0/market-river-native@sha256:062efa59babd527bd0576de867e3892be775ab6701709871788bbc81c7cfd73a"
public_base_url            = "https://market-river-archive.robin-stethem.workers.dev"
prepared_worker_version_id = "73c7739c-7b3c-496b-b2bd-39feff76fc93"
# Cloudflare is the current writer. Any apply must re-verify the AWS fence;
# the per-run aws_writer_fence_verified input is deliberately not persisted.
enable_cloudflare_schedule = true
