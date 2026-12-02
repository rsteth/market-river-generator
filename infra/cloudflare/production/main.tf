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
variable "secrets_store_id" {
  type    = string
  default = "da61f9ea81714425bf353a71b5ac8630"
}
variable "public_base_url" {
  type = string
  validation {
    condition     = can(regex("^https://[a-zA-Z0-9][a-zA-Z0-9.-]+$", var.public_base_url))
    error_message = "Use the HTTPS feed origin without a path or trailing slash."
  }
}
variable "prepared_worker_version_id" {
  description = "The Wrangler-built native Worker version with prepared named image metadata."
  type        = string
  default     = null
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
  writer          = "market-river-writer"
  archive         = "market-river-archive"
  writer_crons    = ["45 13,14 * * MON-FRI", "15 17,18 * * MON-FRI", "20 17,18,20,21 * * MON-FRI"]
  provider_secret = "MARKET_RIVER_REPLICATE_API_TOKEN"
}

resource "cloudflare_worker_version" "writer" {
  account_id         = var.account_id
  worker_id          = local.writer
  compatibility_date = "2026-11-28"
  main_module        = "production-writer.mjs"
  annotations        = { workers_message = "Market River writer managed by Terraform; cron managed separately" }
  containers         = [{ class_name = "MarketRiverWriter" }]
  modules = [for name in ["production-writer.mjs", "market-clock.mjs", "r2-writer-gateway.mjs"] : {
    name           = name
    content_type   = "application/javascript+module"
    content_base64 = filebase64("${path.module}/../../../edge/${name}")
  }]
  bindings = [
    { name = "WRITER", type = "durable_object_namespace", class_name = "MarketRiverWriter" },
    { name = "WRITER_MODE", type = "plain_text", text = "live" },
    { name = "S3_BUCKET", type = "plain_text", text = local.archive },
    { name = "ARCHIVE", type = "r2_bucket", bucket_name = local.archive },
    { name = "CONTAINER_IMAGE", type = "plain_text", text = var.container_image },
    { name = "PUBLIC_BASE_URL", type = "plain_text", text = var.public_base_url },
    { name = "REPLICATE_API_TOKEN", type = "secrets_store_secret", store_id = var.secrets_store_id, secret_name = local.provider_secret },
  ]
  lifecycle {
    create_before_destroy = true
    precondition {
      condition     = startswith(var.container_image, "registry.cloudflare.com/${var.account_id}/")
      error_message = "Use an image from the target Cloudflare account registry."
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
  versions    = [{ version_id = coalesce(var.prepared_worker_version_id, cloudflare_worker_version.writer.id), percentage = 100 }]
  depends_on  = [cloudflare_workers_script_subdomain.writer]
}

resource "cloudflare_workers_cron_trigger" "writer" {
  account_id  = var.account_id
  script_name = local.writer
  schedules   = [for cron in var.enable_cloudflare_schedule ? toset(local.writer_crons) : toset([]) : { cron = cron }]
  depends_on  = [cloudflare_workers_deployment.writer]
  lifecycle {
    precondition {
      condition     = !var.enable_cloudflare_schedule || (var.aws_writer_fence_verified && var.prepared_worker_version_id != null)
      error_message = "Verify the AWS fence, reconcile paid-run claims, and supply the prepared named-image Worker version before enabling cron."
    }
  }
}

