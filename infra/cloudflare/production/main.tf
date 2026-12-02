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
variable "archive_access_key" {
  type      = string
  sensitive = true
}
variable "archive_secret_key" {
  type      = string
  sensitive = true
}
variable "replicate_api_token" {
  type      = string
  sensitive = true
}
variable "public_base_url" {
  type = string
  validation {
    condition     = can(regex("^https://[a-zA-Z0-9][a-zA-Z0-9.-]+$", var.public_base_url))
    error_message = "Use the HTTPS feed origin without a path or trailing slash."
  }
}
variable "enable_cloudflare_schedule" {
  type    = bool
  default = false
}
variable "aws_writer_fence_verified" {
  description = "Set true only after AWS schedules are disabled, no tasks remain, and claims are reconciled."
  type        = bool
  default     = false
}

locals {
  writer       = "market-river-writer"
  archive      = "market-river-archive"
  writer_crons = ["45 13,14 * * MON-FRI", "15 17,18 * * MON-FRI", "20 17,18,20,21 * * MON-FRI"]
  r2_endpoint  = "https://${var.account_id}.r2.cloudflarestorage.com"
}

resource "cloudflare_worker_version" "writer" {
  account_id         = var.account_id
  worker_id          = local.writer
  compatibility_date = "2026-11-28"
  main_module        = "production-writer.mjs"
  annotations        = { workers_message = "Market River writer managed by Terraform; cron managed separately" }
  containers         = [{ class_name = "MarketRiverWriter" }]
  modules = [for name in ["production-writer.mjs", "market-clock.mjs"] : {
    name           = name
    content_type   = "application/javascript+module"
    content_base64 = filebase64("${path.module}/../../../edge/${name}")
  }]
  bindings = [
    { name = "WRITER", type = "durable_object_namespace", class_name = "MarketRiverWriter" },
    { name = "WRITER_MODE", type = "plain_text", text = "live" },
    { name = "S3_BUCKET", type = "plain_text", text = local.archive },
    { name = "R2_S3_ENDPOINT", type = "plain_text", text = local.r2_endpoint },
    { name = "PUBLIC_BASE_URL", type = "plain_text", text = var.public_base_url },
    { name = "AWS_ACCESS_KEY_ID", type = "secret_text", text = var.archive_access_key },
    { name = "AWS_SECRET_ACCESS_KEY", type = "secret_text", text = var.archive_secret_key },
    { name = "REPLICATE_API_TOKEN", type = "secret_text", text = var.replicate_api_token },
  ]
  lifecycle {
    precondition {
      condition     = can(regex("^[0-9a-f]{32}$", var.archive_access_key)) && can(regex("^[0-9a-f]{64}$", var.archive_secret_key)) && length(trimspace(var.replicate_api_token)) > 0
      error_message = "Supply the scoped R2 S3 pair and existing Replicate token without exposing values."
    }
  }
}

resource "cloudflare_workers_script_subdomain" "writer" {
  account_id       = var.account_id
  script_name      = local.writer
  enabled          = false
  previews_enabled = false
}

resource "cloudflare_workers_deployment" "writer" {
  account_id  = var.account_id
  script_name = local.writer
  strategy    = "percentage"
  versions    = [{ version_id = cloudflare_worker_version.writer.id, percentage = 100 }]
  depends_on  = [cloudflare_workers_script_subdomain.writer]
}

resource "cloudflare_workers_cron_trigger" "writer" {
  account_id  = var.account_id
  script_name = local.writer
  schedules   = [for cron in var.enable_cloudflare_schedule ? toset(local.writer_crons) : toset([]) : { cron = cron }]
  depends_on  = [cloudflare_workers_deployment.writer]
  lifecycle {
    precondition {
      condition     = !var.enable_cloudflare_schedule || var.aws_writer_fence_verified
      error_message = "Verify the AWS writer fence and reconcile the paid-run claims before enabling Cloudflare scheduled renders."
    }
  }
}

