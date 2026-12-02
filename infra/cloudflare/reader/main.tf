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

resource "cloudflare_worker" "reader" {
  account_id = var.account_id
  name       = "market-river-archive"

  lifecycle {
    # The separate subdomain resource owns this setting. Do not let the
    # provider default on cloudflare_worker reset the public feed hostname.
    ignore_changes = [subdomain]
  }
}

resource "cloudflare_worker_version" "reader" {
  account_id         = var.account_id
  worker_id          = cloudflare_worker.reader.name
  compatibility_date = "2026-11-28"
  main_module        = "preview.mjs"
  annotations        = { workers_message = "Read-only Market River archive; atomic latest and recent feed views" }
  modules = [{
    name           = "preview.mjs"
    content_type   = "application/javascript+module"
    content_base64 = filebase64("${path.module}/../../../edge/preview.mjs")
  }]
  bindings = [
    { name = "ARCHIVE", type = "r2_bucket", bucket_name = "market-river-archive" },
    { name = "ATOMIC_FEED", type = "plain_text", text = "1" },
  ]
}

resource "cloudflare_workers_deployment" "reader" {
  account_id  = var.account_id
  script_name = cloudflare_worker.reader.name
  strategy    = "percentage"
  versions    = [{ version_id = cloudflare_worker_version.reader.id, percentage = 100 }]
}

resource "cloudflare_workers_script_subdomain" "reader" {
  account_id       = var.account_id
  script_name      = cloudflare_worker.reader.name
  enabled          = true
  previews_enabled = false
  depends_on       = [cloudflare_workers_deployment.reader]
}

