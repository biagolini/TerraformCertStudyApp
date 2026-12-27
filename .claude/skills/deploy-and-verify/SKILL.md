---
name: deploy-and-verify
description: Run the Studium deployment (terraform validate, plan, apply from backend/environments/production) and verify it afterwards, including validating Terraform offline, importing resources that already exist in AWS, and smoke-testing the deployed data Lambda as a given user without a browser. Use when the user asks to deploy, apply, validate or plan Terraform, or to check that a backend change works in production.
---

# Deploying and verifying

Conventions for writing Terraform are in steering (`terraform.md`). This is the procedure to run it.

## Before applying

- Run the checks for what changed: frontend (`npx ng test --no-watch`, `npx ng build`, `node scripts/check-i18n-keys.mjs`, `node scripts/check-no-emoji.mjs`, `node scripts/check-layout-width.mjs` from `frontend/`), Lambda (`python3 -m py_compile <file>`, then remove `__pycache__`).
- `git status`: with `frontend_deploy_enabled = true` the apply builds and uploads the working tree, so commit or mention anything uncommitted first.
- Never run `apply` unless the user asked for it in this conversation.

## Validate and plan

```bash
cd backend/environments/production
terraform init -backend-config=backend.hcl   # once, or after a provider/backend change
terraform plan -out=tfplan
terraform show -no-color tfplan | grep -E "^  # |Plan:"   # the summary to report
```

Offline validation: from Terraform 1.15, `terraform validate` evaluates the partial `backend "s3" {}` block and fails on a missing `bucket`/`key`, even with `-backend=false`. Add a temporary, gitignored `override.tf` with `terraform { backend "local" {} }`, validate, and delete it.

Read the plan before applying. `null_resource.*_build`, `frontend_deploy` and `cloudfront_invalidation` being replaced is normal (they are keyed on source hashes). A replacement of a table, bucket, user pool or log group is not: stop and ask.

A resource that already exists in AWS but not in state (for example a log group Lambda created on its own) is adopted with a temporary `imports.tf` in the environment (`import { to = module.main.<address> id = "<id>" }`, `for_each` for several), planned (`N to import`), applied, then the file is deleted. Never recreate it.

## Apply

```bash
terraform apply -no-color tfplan && rm -f tfplan
```

## Verify in production

Report what was checked, with numbers. Useful checks:

- Lambda errors and duration: CloudWatch `get-metric-statistics` (`AWS/Lambda`, `Errors` / `Duration`) and `filter-log-events` on `/aws/lambda/study-<name>`.
- The data Lambda as a given user, without a browser: API Gateway's Cognito authorizer validates the token in normal use and the Lambda only decodes the JWT payload for `sub`, so invoke the function directly (`aws lambda invoke --function-name study-data`) with an API Gateway proxy event whose `Authorization: Bearer <header>.<payload>.x` carries `{"sub": "<sub>"}`. The `sub` comes from Cognito `list-users --filter 'email = "<email>"'`. `GET /data` answers `{url, etag}`; download the URL and gunzip it to inspect the dataset.
- A frontend change: after the apply, the user reloads the page; CloudFront was invalidated by the apply.

Delete every temporary script and payload afterwards. Never write real emails, subs, pool ids, profiles, bucket names or domains into the repo.
