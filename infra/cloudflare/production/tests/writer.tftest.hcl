
mock_provider "cloudflare" {}

variables {
  account_id          = "00000000000000000000000000000000"
  archive_access_key  = "00000000000000000000000000000000"
  archive_secret_key  = "0000000000000000000000000000000000000000000000000000000000000000"
  replicate_api_token = "mock-replicate"
  public_base_url     = "https://reader.example.com"
}

run "default_has_no_triggers_and_no_public_writer" {
  command = plan
  assert {
    condition     = length(cloudflare_workers_cron_trigger.writer.schedules) == 0 && !cloudflare_workers_script_subdomain.writer.enabled && !cloudflare_workers_script_subdomain.writer.previews_enabled
    error_message = "Default deployment must not accept public or scheduled requests."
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
  }
  assert {
    condition     = length(cloudflare_workers_cron_trigger.writer.schedules) == 3
    error_message = "All production candidate cron groups must be configured."
  }
}

