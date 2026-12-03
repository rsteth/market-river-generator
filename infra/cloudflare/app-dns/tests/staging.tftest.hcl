mock_provider "cloudflare" {}

variables {
  account_id = "0123456789abcdef0123456789abcdef"
  domain     = "reads.sh"
  records = {
    apex       = { name = "reads.sh", type = "CNAME", content = "d1erj1b5tl5ert.cloudfront.net", ttl = 300 }
    delegation = { name = "_acme-challenge.reads.sh", type = "NS", content = "ns1.example.com", ttl = 300 }
    proof      = { name = "proof.reads.sh", type = "TXT", content = "fictional", ttl = 300 }
  }
}

run "preserve_aws_and_subdomain_ns_without_proxy" {
  command = plan
  assert {
    condition     = cloudflare_zone.app.type == "full" && alltrue([for r in cloudflare_dns_record.existing : !r.proxied])
    error_message = "Staging must leave existing origins unproxied."
  }
  assert {
    condition     = cloudflare_dns_record.existing["apex"].content == "d1erj1b5tl5ert.cloudfront.net" && cloudflare_dns_record.existing["delegation"].type == "NS"
    error_message = "Reads must retain the CloudFront target and ACME delegation."
  }
}

run "reject_wrong_aws_origin" {
  command = plan
  variables {
    records = { apex = { name = "reads.sh", type = "A", content = "192.0.2.1", ttl = 300 } }
  }
  expect_failures = [cloudflare_zone.app]
}

run "reject_out_of_zone_record" {
  command = plan
  variables {
    records = { apex = { name = "unrelated.example", type = "A", content = "192.0.2.1", ttl = 300 } }
  }
  expect_failures = [var.records]
}
