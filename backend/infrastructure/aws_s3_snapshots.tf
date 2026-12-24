# ============================================================================
# S3 — Data snapshots (GET /data download offload)
# ============================================================================
# GET /data returns the user's whole dataset. Once questions passed ~6 MB the
# response no longer fit a buffered Lambda payload (hard 6 MB limit, not
# adjustable) and every login failed with 413. The data Lambda now writes the
# dataset here as gzip JSON (snapshots/{sub}/data.json.gz) and returns a
# short-lived presigned GET, so the bytes never pass through Lambda or API
# Gateway.
#
# A bucket of its own instead of a prefix in the assets bucket: assets is
# versioned (every login would leave a noncurrent copy behind), emits
# EventBridge Object Created events (the import trigger listens there) and is
# in the AWS Backup plan. Snapshots are disposable, rebuilt on each request,
# so none of that applies here. No standing cost: S3 is pay per request.

resource "aws_s3_bucket" "snapshots" {
  bucket        = "${var.project_prefix}-snapshots-${data.aws_caller_identity.current.account_id}"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# The SPA fetches the presigned URL from its own origin, so S3 needs CORS for
# GET. The URL signature is the access control; CORS only lets the browser
# read the response.
resource "aws_s3_bucket_cors_configuration" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = ["*"]
    allowed_headers = ["*"]
    max_age_seconds = 3600
  }
}

# One object per user, overwritten on each changed GET /data. Expire after a
# day (the S3 minimum) so an idle account holds no copy of its data here.
resource "aws_s3_bucket_lifecycle_configuration" "snapshots" {
  bucket = aws_s3_bucket.snapshots.id

  rule {
    id     = "expire-snapshots"
    status = "Enabled"
    filter {}
    expiration {
      days = 1
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}
