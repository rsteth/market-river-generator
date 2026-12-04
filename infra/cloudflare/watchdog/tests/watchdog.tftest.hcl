mock_provider "cloudflare" {}

variables {
  account_id         = "00000000000000000000000000000000"
  calendar_path      = "tests/calendar.fixture.json"
  calendar_sha256    = filesha256("tests/calendar.fixture.json")
  observe_not_before = "2026-11-27T16:00:00Z"
}

run "private_disarmed_service_only" {
  command = plan
  assert {
    condition     = !cloudflare_workers_script_subdomain.watchdog.enabled && !cloudflare_workers_script_subdomain.watchdog.previews_enabled && length(cloudflare_workers_cron_trigger.watchdog.schedules) == 0
    error_message = "A default watchdog cannot accept public requests or a schedule."
  }
  assert {
    condition = alltrue([
      for binding in cloudflare_worker_version.watchdog.bindings :
      contains(["service", "durable_object_namespace", "plain_text"], binding.type)
      ]) && length([
      for binding in cloudflare_worker_version.watchdog.bindings : binding
      if binding.type == "service" && binding.service == "market-river-archive"
    ]) == 1
    error_message = "Only the published archive reader and watchdog state may be bound, not the writer, R2 or secrets."
  }
}

run "reject_unreviewed_calendar" {
  command = plan
  variables { calendar_sha256 = "unreviewed" }
  expect_failures = [cloudflare_worker_version.watchdog]
}

run "reject_out_of_range_activation" {
  command = plan
  variables { observe_not_before = "2028-01-01T00:00:00Z" }
  expect_failures = [cloudflare_worker_version.watchdog]
}

run "armed_calendar_has_single_cron" {
  command = plan
  variables { enable_schedule = true }
  assert {
    condition     = length(cloudflare_workers_cron_trigger.watchdog.schedules) == 1 && !cloudflare_workers_script_subdomain.watchdog.enabled
    error_message = "Arming adds only the watchdog cron, never public ingress."
  }
}
