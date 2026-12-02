terraform {
  required_version = ">= 1.11, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.29.0"
    }
  }
}

variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "Use the exact Cloudflare account ID."
  }
}

resource "cloudflare_r2_bucket" "state" {
  account_id = var.account_id
  name       = "market-river-tf-state"
  lifecycle {
    prevent_destroy = true
  }
}
