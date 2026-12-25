# ============================================================================
# CloudWatch Logs — retention for the Lambdas whose log group Lambda created
# ============================================================================
# These five Lambdas never declared a log group, so Lambda created one on the
# first invocation with "never expire". The data Lambda's alone had grown past
# 30 MB. Managing them here gives them the same 14-day retention as every other
# log group in this stack (import-explain, review, mcp-aws-docs, AgentCore,
# Step Functions): enough to debug a recent import, nothing paid for forever.
# On a fresh deploy Terraform creates them before the first invocation.

locals {
  lambda_log_groups = {
    converse          = aws_lambda_function.converse.function_name
    data              = aws_lambda_function.data.function_name
    import_extract    = aws_lambda_function.import_extract.function_name
    import_finalize   = aws_lambda_function.import_finalize.function_name
    import_preprocess = aws_lambda_function.import_preprocess.function_name
  }
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each          = local.lambda_log_groups
  name              = "/aws/lambda/${each.value}"
  retention_in_days = 14
}
