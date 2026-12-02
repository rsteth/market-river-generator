mock_provider "cloudflare" {}
variables {
  account_id = "0123456789abcdef0123456789abcdef"
}
run "separate_state_bucket" {
  command = plan
  assert {
    condition     = cloudflare_r2_bucket.state.name == "market-river-tf-state"
    error_message = "State must not share the application archive bucket."
  }
}
