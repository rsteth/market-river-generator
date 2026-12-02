# Copy to a separately ignored *.backend.hcl file and substitute the account ID.
# Backend S3 credentials are provided via environment/approved credential store only.
bucket = "market-river-tf-state"
key    = "writer-rehearsal/terraform.tfstate"
endpoints = {
  s3 = "https://REPLACE_WITH_ACCOUNT_ID.r2.cloudflarestorage.com"
}
