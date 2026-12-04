terraform {
  required_version = "~> 1.13"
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

variable "account_id" {
  type = string
}

variable "domain" {
  type = string

  validation {
    condition     = contains(["gathermotion.io", "reads.sh"], var.domain)
    error_message = "Use a separate state for either Gather Motion or Reads."
  }
}

variable "existing_zone_id" {
  description = "ID of an independently verified pending zone bootstrapped without nameserver changes. Null creates a new zone."
  type        = string
  default     = null
  validation {
    condition     = var.existing_zone_id == null ? true : can(regex("^[0-9a-f]{32}$", var.existing_zone_id))
    error_message = "Use the exact independently verified Cloudflare zone ID."
  }
}

import {
  for_each = var.existing_zone_id == null ? {} : { verified = var.existing_zone_id }
  to       = cloudflare_zone.app
  id       = each.value
}

variable "records" {
  description = "Exact records from verified registrar inventory; stable keys distinguish multi-value records."
  type = map(object({
    name     = string
    type     = string
    content  = string
    ttl      = number
    priority = optional(number)
  }))

  validation {
    condition = length(var.records) > 0 && alltrue([
      for record in values(var.records) :
      (record.name == var.domain || endswith(record.name, ".${var.domain}")) &&
      contains(["A", "AAAA", "CAA", "CNAME", "MX", "NS", "TXT"], record.type) &&
      !(record.name == var.domain && record.type == "NS")
    ])
    error_message = "Use exact, in-zone records and omit the old apex nameservers. Extend the supported types if the inventory contains additional types."
  }
}

locals {
  apex_addresses = [
    for r in values(var.records) : r
    if r.name == var.domain && contains(["A", "AAAA", "CNAME"], r.type)
  ]
  reads_acme_servers = toset([
    for r in values(var.records) : trimsuffix(r.content, ".")
    if r.name == "_acme-challenge.reads.sh" && r.type == "NS"
  ])
}

resource "cloudflare_zone" "app" {
  account = { id = var.account_id }
  name    = var.domain
  type    = "full"

  lifecycle {
    prevent_destroy = true
    precondition {
      condition = length(local.apex_addresses) == 1 && (
        var.domain == "reads.sh" ? anytrue([
          for r in local.apex_addresses : r.type == "CNAME" && trimsuffix(r.content, ".") == "d1erj1b5tl5ert.cloudfront.net"
          ]) : anytrue([
          for r in local.apex_addresses : r.type == "A" && r.content == "54.156.71.12"
        ])
      )
      error_message = "The current AWS origin must be the single apex address throughout DNS staging."
    }
    precondition {
      condition = var.domain != "reads.sh" || (
        local.reads_acme_servers == toset([
          "ns-147.awsdns-18.com",
          "ns-990.awsdns-59.net",
          "ns-1509.awsdns-60.org",
          "ns-1583.awsdns-05.co.uk",
        ]) &&
        anytrue([for r in values(var.records) : r.name == "origin.reads.sh" && r.type == "A" && r.content == "100.27.174.102"]) &&
        anytrue([for r in values(var.records) : r.name == "openai-business-profile.reads.sh" && r.type == "TXT"])
      )
      error_message = "Keep the verified Reads studio origin, ACME delegation and verification TXT while traffic is on AWS."
    }
  }
}

resource "cloudflare_dns_record" "existing" {
  for_each = var.records
  zone_id  = cloudflare_zone.app.id
  name     = each.value.name
  type     = each.value.type
  content  = each.value.content
  ttl      = each.value.ttl
  priority = each.value.priority
  proxied  = false
}

output "zone_id" {
  value = cloudflare_zone.app.id
}

output "assigned_nameservers" {
  value = cloudflare_zone.app.name_servers
}
