terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.29.0"
    }
  }
  backend "s3" {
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

variable "calendar_path" {
  type        = string
  description = "Absolute path to the verified, generated NYSE calendar JSON."
}

variable "calendar_sha256" {
  type        = string
  description = "SHA-256 of the calendar file reviewed for this release."
}

variable "observe_not_before" {
  type        = string
  description = "UTC time before which planned publications are never inspected; retain across normal upgrades."
}

variable "enable_schedule" {
  type    = bool
  default = false
}

locals {
  name    = "market-river-publication-watchdog"
  origin  = "https://market-river-archive.robin-stethem.workers.dev"
  reader  = "market-river-archive"
  bundle  = jsondecode(file(var.calendar_path))
  sources = ["publication-watchdog.mjs", "publication-verifier.mjs", "market-clock.mjs"]
}

resource "cloudflare_worker" "watchdog" {
  account_id    = var.account_id
  name          = local.name
  observability = { enabled = true, head_sampling_rate = 1 }
  lifecycle {
    ignore_changes = [subdomain]
  }
}

resource "cloudflare_worker_version" "watchdog" {
  account_id         = var.account_id
  worker_id          = cloudflare_worker.watchdog.name
  compatibility_date = "2026-11-28"
  main_module        = "publication-watchdog.mjs"
  exports            = { WatchdogState = { type = "durable-object", storage = "sqlite" } }
  annotations        = { workers_message = "Private publication-only Market River verifier; no writer bindings" }
  modules = concat([
    for name in local.sources : {
      name           = name
      content_type   = "application/javascript+module"
      content_base64 = filebase64("${path.module}/../../../edge/${name}")
    }
    ], [{
      name           = "watchdog-calendar.mjs"
      content_type   = "application/javascript+module"
      content_base64 = base64encode("export default ${jsonencode(local.bundle)};\n")
  }])
  bindings = [
    { name = "WD_STATE", type = "durable_object_namespace", class_name = "WatchdogState" },
    { name = "ARCHIVE_READER", type = "service", service = local.reader, environment = "production" },
    { name = "ARCHIVE_ORIGIN", type = "plain_text", text = local.origin },
    { name = "OBSERVE_NOT_BEFORE", type = "plain_text", text = var.observe_not_before },
  ]
  lifecycle {
    create_before_destroy = true
    precondition {
      condition = try(
        filesha256(var.calendar_path) == var.calendar_sha256 && local.bundle.calendar == "NYSE"
        && local.bundle.version == "5.4.0" && local.bundle.maxWriterDelayMs == 1200000
        && join(",", local.bundle.weather) == "sunny,cloudy,rainy" && length(local.bundle.events) > 0
        && timecmp(var.observe_not_before, local.bundle.endAt) < 0, false
      )
      error_message = "Pin a generated writer-compatible NYSE calendar covering the initial observation time."
    }
  }
}

resource "cloudflare_workers_script_subdomain" "watchdog" {
  account_id       = var.account_id
  script_name      = cloudflare_worker.watchdog.name
  enabled          = false
  previews_enabled = false
}

resource "cloudflare_workers_deployment" "watchdog" {
  account_id  = var.account_id
  script_name = cloudflare_worker.watchdog.name
  strategy    = "percentage"
  versions    = [{ version_id = cloudflare_worker_version.watchdog.id, percentage = 100 }]
  depends_on  = [cloudflare_workers_script_subdomain.watchdog]
}

resource "cloudflare_workers_cron_trigger" "watchdog" {
  account_id  = var.account_id
  script_name = cloudflare_worker.watchdog.name
  schedules   = var.enable_schedule ? [{ cron = "*/5 * * * MON-FRI" }] : []
  depends_on  = [cloudflare_workers_deployment.watchdog]
  lifecycle {
    precondition {
      condition = !var.enable_schedule || try(
        timecmp(plantimestamp(), local.bundle.startAt) >= 0
        && timecmp(timeadd(plantimestamp(), "504h"), local.bundle.endAt) < 0, false
      )
      error_message = "Arm only a currently covered calendar with more than 21 days before expiry."
    }
  }
}
