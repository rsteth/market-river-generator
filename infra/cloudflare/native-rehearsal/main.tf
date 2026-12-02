terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.29.0"
    }
  }
  backend "s3" {
    # The 's3' protocol is served by R2, which encrypts objects at rest.
    region                      = "auto"
    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
    use_path_style              = true
    use_lockfile                = true
  }
}


variable "account_id" { type = string }
variable "container_image" {
  type = string
  validation {
    condition     = can(regex("^registry[.]cloudflare[.]com/[0-9a-f]{32}/[a-z0-9][a-z0-9._/-]*@sha256:[0-9a-f]{64}$", var.container_image))
    error_message = "Use an immutable Cloudflare registry image digest."
  }
}
variable "run_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.run_id))
    error_message = "Use a 32-character lowercase hex run ID."
  }
}
variable "expires_at" { type = string }
variable "prepared_worker_version_id" {
  description = "A named-image Worker version prepared by the versioned Wrangler build step."
  type        = string
  default     = null
}
variable "prepared_expires_at" {
  type    = string
  default = null
}
variable "enable_rehearsal" {
  type    = bool
  default = false
}

locals {
  name = "market-river-native-rehearsal"
}

resource "cloudflare_r2_bucket" "scratch" {
  account_id = var.account_id
  name       = "market-river-archive-native-rehearsal"
}

resource "cloudflare_worker" "probe" {
  account_id    = var.account_id
  name          = local.name
  observability = { enabled = true }
}

resource "cloudflare_worker_version" "probe" {
  account_id         = var.account_id
  worker_id          = cloudflare_worker.probe.name
  compatibility_date = "2026-11-28"
  main_module        = "production-writer.mjs"
  annotations        = { workers_message = "Synthetic scratch only; no credentials or provider calls" }
  containers         = [{ class_name = "MarketRiverWriter" }]
  exports = {
    MarketRiverWriter = { type = "durable-object", storage = "sqlite" }
    ArchiveGateway    = { type = "worker" }
  }
  modules = [for name in ["production-writer.mjs", "market-clock.mjs", "r2-writer-gateway.mjs"] : {
    name           = name
    content_type   = "application/javascript+module"
    content_base64 = filebase64("${path.module}/../../../edge/${name}")
  }]
  bindings = [
    { name = "WRITER_MODE", type = "plain_text", text = "rehearsal" },
    { name = "S3_BUCKET", type = "plain_text", text = cloudflare_r2_bucket.scratch.name },
    { name = "ARCHIVE", type = "r2_bucket", bucket_name = cloudflare_r2_bucket.scratch.name },
    { name = "CONTAINER_IMAGE", type = "plain_text", text = var.container_image },
    { name = "REHEARSAL_RUN_ID", type = "plain_text", text = var.run_id },
    { name = "REHEARSAL_EXPIRES_AT", type = "plain_text", text = var.expires_at },
  ]
  lifecycle {
    create_before_destroy = true
    precondition {
      condition     = startswith(var.container_image, "registry.cloudflare.com/${var.account_id}/")
      error_message = "Use an image from the target account's registry."
    }
  }
}

resource "cloudflare_workers_deployment" "probe" {
  account_id  = var.account_id
  script_name = cloudflare_worker.probe.name
  strategy    = "percentage"
  versions    = [{ version_id = coalesce(var.prepared_worker_version_id, cloudflare_worker_version.probe.id), percentage = 100 }]
}

resource "cloudflare_workers_script_subdomain" "probe" {
  account_id       = var.account_id
  script_name      = cloudflare_worker.probe.name
  enabled          = false
  previews_enabled = false
  depends_on       = [cloudflare_workers_deployment.probe]
}

# Provider 5.29.0 can attach a class but cannot register a new Container
# application. Keep the scoped, idempotent control-plane step in this graph.
resource "terraform_data" "scratch_container" {
  triggers_replace = [cloudflare_worker.probe.id, filesha256("${path.module}/ensure_container.py")]
  depends_on       = [cloudflare_workers_script_subdomain.probe]
  provisioner "local-exec" {
    command     = "python3 ensure_container.py $MR_SCRATCH_ACCOUNT"
    working_dir = path.module
    environment = { MR_SCRATCH_ACCOUNT = var.account_id }
  }
}

resource "cloudflare_workers_cron_trigger" "probe" {
  account_id  = var.account_id
  script_name = cloudflare_worker.probe.name
  schedules   = var.enable_rehearsal ? [{ cron = "* * * * *" }] : []
  depends_on  = [terraform_data.scratch_container]
  lifecycle {
    precondition {
      condition     = !var.enable_rehearsal || try(timecmp(coalesce(var.prepared_expires_at, var.expires_at), plantimestamp()) > 0 && timecmp(coalesce(var.prepared_expires_at, var.expires_at), timeadd(plantimestamp(), "15m")) <= 0, false)
      error_message = "Arm only with a fresh expiry less than 15 minutes away."
    }
  }
}

