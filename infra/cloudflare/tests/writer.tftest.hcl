mock_provider "cloudflare" {
  mock_resource "cloudflare_account_token" {
    defaults = { id = "synthetic-key-id", value = "synthetic-token" }
  }
}
variables {
  r2_item_write_permission_group_id = "0123456789abcdef0123456789ab0001"
  account_id                        = "0123456789abcdef0123456789abcdef"
  expires_on                        = timeadd(timestamp(), "2h")
}
run "inactive_rehearsal" {
  command = apply
  assert {
    condition     = nonsensitive(one([for b in cloudflare_worker_version.disabled.bindings : b.text if b.name == "WRITER_MODE"])) == "disabled"
    error_message = "The candidate must remain disabled."
  }
  assert {
    condition     = one(cloudflare_account_token.writer.policies).resources == jsonencode({ "com.cloudflare.edge.r2.bucket.0123456789abcdef0123456789abcdef_default_market-river-archive" = "*" })
    error_message = "Only the exact archive bucket is authorized."
  }
  assert {
    condition     = nonsensitive(one([for b in cloudflare_worker_version.disabled.bindings : b.text if b.name == "AWS_ACCESS_KEY_ID"])) == "synthetic-key-id" && nonsensitive(one([for b in cloudflare_worker_version.disabled.bindings : b.text if b.name == "AWS_SECRET_ACCESS_KEY"])) == sha256("synthetic-token")
    error_message = "S3 credentials must follow the Cloudflare derivation."
  }
  assert {
    condition     = !contains([for b in cloudflare_worker_version.disabled.bindings : b.name], "REPLICATE_API_TOKEN")
    error_message = "The rehearsal must omit the Replicate token."
  }
}
run "reject_long_lived_token" {
  command = plan
  variables {
    expires_on = "2099-12-31T00:00:00Z"
  }
  expect_failures = [cloudflare_account_token.writer]
}
