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
variable "expires_on" { type = string }
variable "replicate_api_token" {
  type      = string
  sensitive = true
  default   = null
}

locals {
  bucket_name  = "market-river-archive"
  bucket_scope = format("com.cloudflare.edge.r2.bucket.%s_default_%s", var.account_id, local.bucket_name)

}

variable "r2_item_write_permission_group_id" {
  description = "Account permission-group ID verified as Workers R2 Storage Bucket Item Write. Never supply the account-level R2 admin group."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.r2_item_write_permission_group_id))
    error_message = "Supply the verified bucket-item permission group ID."
  }
}
resource "cloudflare_account_token" "writer" {
  account_id = var.account_id
  name       = "market-river-writer-r2-rehearsal"
  expires_on = var.expires_on
  policies = [{
    effect    = "allow"
    resources = jsonencode({ (local.bucket_scope) = "*" })
    permission_groups = [{
      id = var.r2_item_write_permission_group_id
    }]
  }]
  lifecycle {
    precondition {
      condition     = timecmp(var.expires_on, plantimestamp()) > 0 && timecmp(var.expires_on, timeadd(plantimestamp(), "24h")) < 0
      error_message = "The rehearsal token must expire in the future and in less than 24 hours."
    }
  }
}
resource "cloudflare_worker_version" "disabled" {
  account_id         = var.account_id
  worker_id          = "market-river-writer"
  compatibility_date = "2026-11-28"
  main_module        = "production-writer.mjs"
  annotations        = { workers_message = "Terraform rehearsal; disabled and not deployed" }
  containers         = [{ class_name = "MarketRiverWriter" }]
  modules = [for name in ["production-writer.mjs", "market-clock.mjs"] : {
    name           = name
    content_type   = "application/javascript+module"
    content_base64 = filebase64(join("/", [path.module, "../../edge", name]))
  }]
  bindings = concat([
    { name = "WRITER", type = "durable_object_namespace", class_name = "MarketRiverWriter" },
    { name = "WRITER_MODE", type = "plain_text", text = "disabled" },
    { name = "S3_BUCKET", type = "plain_text", text = local.bucket_name },
    { name = "R2_S3_ENDPOINT", type = "plain_text", text = format("https://%s.r2.cloudflarestorage.com", var.account_id) },
    { name = "AWS_ACCESS_KEY_ID", type = "secret_text", text = cloudflare_account_token.writer.id },
    { name = "AWS_SECRET_ACCESS_KEY", type = "secret_text", text = sha256(cloudflare_account_token.writer.value) }
    ], var.replicate_api_token == null ? [] : [
    { name = "REPLICATE_API_TOKEN", type = "secret_text", text = var.replicate_api_token }
  ])
}
output "inactive_worker_version" {
  value = cloudflare_worker_version.disabled.id
}
