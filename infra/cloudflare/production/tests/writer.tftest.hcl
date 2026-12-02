
mock_provider "cloudflare" {}

variables {
  account_id      = "00000000000000000000000000000000"
  container_image = "registry.cloudflare.com/00000000000000000000000000000000/market-river@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  public_base_url = "https://reader.example.com"
}

run "default_has_no_triggers_and_no_public_writer" {
  command = plan
  assert {
    condition     = length(cloudflare_workers_cron_trigger.writer.schedules) == 0 && !cloudflare_workers_script_subdomain.writer.enabled && !cloudflare_workers_script_subdomain.writer.previews_enabled
    error_message = "Default deployment must not accept public or scheduled requests."
  }
  assert {
    condition = alltrue([
      for b in cloudflare_worker_version.writer.bindings : !contains(["secret_text", "secret_key"], b.type)
      ]) && anytrue([
      for b in cloudflare_worker_version.writer.bindings : b.type == "r2_bucket" && b.name == "ARCHIVE" && b.bucket_name == "market-river-archive"
      ]) && anytrue([
      for b in cloudflare_worker_version.writer.bindings : b.type == "secrets_store_secret" && b.secret_name == "MARKET_RIVER_REPLICATE_API_TOKEN"
    ])
    error_message = "The archive must be keyless and Replicate must be bound by reference."
  }
}

run "reject_arming_before_aws_fenced" {
  command = plan
  variables { enable_cloudflare_schedule = true }
  expect_failures = [cloudflare_workers_cron_trigger.writer]
}

run "allow_arming_after_fence" {
  command = plan
  variables {
    enable_cloudflare_schedule = true
    aws_writer_fence_verified  = true
    prepared_worker_version_id = "00000000-0000-0000-0000-000000000000"
  }
  assert {
    condition     = length(cloudflare_workers_cron_trigger.writer.schedules) == 3
    error_message = "All production candidate cron groups must be configured."
  }
}

