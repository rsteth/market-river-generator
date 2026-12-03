mock_provider "cloudflare" {}

variables {
  account_id = "0123456789abcdef0123456789abcdef"
  domain     = "reads.sh"
  records = {
    apex   = { name = "reads.sh", type = "CNAME", content = "d1erj1b5tl5ert.cloudfront.net", ttl = 300 }
    origin = { name = "origin.reads.sh", type = "A", content = "100.27.174.102", ttl = 1800 }
    ns1    = { name = "_acme-challenge.reads.sh", type = "NS", content = "ns-147.awsdns-18.com.", ttl = 1800 }
    ns2    = { name = "_acme-challenge.reads.sh", type = "NS", content = "ns-990.awsdns-59.net.", ttl = 1800 }
    ns3    = { name = "_acme-challenge.reads.sh", type = "NS", content = "ns-1509.awsdns-60.org.", ttl = 1800 }
    ns4    = { name = "_acme-challenge.reads.sh", type = "NS", content = "ns-1583.awsdns-05.co.uk.", ttl = 1800 }
    proof  = { name = "openai-business-profile.reads.sh", type = "TXT", content = "fictional", ttl = 300 }
  }
}

run "preserve_aws_and_subdomain_ns_without_proxy" {
  command = plan
  assert {
    condition     = cloudflare_zone.app.type == "full" && alltrue([for r in cloudflare_dns_record.existing : !r.proxied])
    error_message = "Staging must leave existing origins unproxied."
  }
  assert {
    condition     = cloudflare_dns_record.existing["apex"].content == "d1erj1b5tl5ert.cloudfront.net" && cloudflare_dns_record.existing["ns1"].type == "NS"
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

run "gather_uses_existing_apex_and_www" {
  command = plan
  variables {
    domain = "gathermotion.io"
    records = {
      apex = { name = "gathermotion.io", type = "A", content = "54.156.71.12", ttl = 1800 }
      www  = { name = "www.gathermotion.io", type = "CNAME", content = "gathermotion.io", ttl = 1800 }
    }
  }
  assert {
    condition     = cloudflare_dns_record.existing["www"].content == "gathermotion.io"
    error_message = "Keep the Gather Motion www target during staging."
  }
}
