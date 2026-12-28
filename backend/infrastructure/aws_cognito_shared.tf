# ============================================================================
# Cognito — Shared User Pool (owned by the shared-accounts project)
# ============================================================================
# Studium no longer owns a user pool. Identities live in one pool shared by
# the family's applications (repository TerraformSharedCognitoAccounts), which
# publishes its ids in SSM Parameter Store. This app has its own app client
# there, and a user signs in here only when they are in the `app-studium` or
# `admins` group (enforced by that project's Pre token generation trigger).
# Reading SSM, not that project's state, keeps the two decoupled.

data "aws_ssm_parameter" "cognito_user_pool_id" {
  name = "${var.shared_auth_ssm_prefix}/user-pool-id"
}

data "aws_ssm_parameter" "cognito_user_pool_arn" {
  name = "${var.shared_auth_ssm_prefix}/user-pool-arn"
}

data "aws_ssm_parameter" "cognito_client_id" {
  name = "${var.shared_auth_ssm_prefix}/clients/studium/id"
}

data "aws_ssm_parameter" "cognito_hosted_domain" {
  name = "${var.shared_auth_ssm_prefix}/hosted-domain"
}

locals {
  cognito_user_pool_id  = nonsensitive(data.aws_ssm_parameter.cognito_user_pool_id.value)
  cognito_user_pool_arn = nonsensitive(data.aws_ssm_parameter.cognito_user_pool_arn.value)
  cognito_client_id     = nonsensitive(data.aws_ssm_parameter.cognito_client_id.value)
  cognito_domain        = nonsensitive(data.aws_ssm_parameter.cognito_hosted_domain.value)
}
