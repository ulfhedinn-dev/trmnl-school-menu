# External freshness check (AWS)

GitHub's scheduler is unreliable (Dec 7, 2026: all runs skipped; Dec 8 and 9: the canary ran 9-12 hours late), and a canary can't alert on the scheduler it depends on. This stack runs the same checks from AWS.

| Resource | Name |
|---|---|
| Lambda (Node 22, arm64, 256 MB) | `trmnl-school-menu-freshness-check` |
| EventBridge Scheduler schedules | weekdays 7:40 AM and 12:40 PM `America/Los_Angeles` (DST-safe; same slots as `canary.yml`) |
| CloudWatch alarm | `trmnl-school-menu-freshness-check-errors`: the check itself failed to run (backstop) |
| IAM | function role: `sns:Publish` on `ulfhedinn-owner-alerts` only (plus logs); scheduler role: invoke this one function |

What it checks is exactly `scripts/canary.js`: HTTP 200, footer "Updated ..." under 3 days old, page shows the day the menu source says (either day after 1 PM PT), and the HealthePro source still parses. `build.sh` copies `canary.js` and `generate.js` into the Lambda bundle, so the two can't drift. On a problem it emails the owner via the shared SNS topic with subject `trmnl-school-menu (AWS check): <reason>`. It does not use the GitHub OIDC role or repo variables.

**Cost:** about $0. About 44 invocations a month (~5 s each, 256 MB) is far inside the Lambda free tier; EventBridge Scheduler's free tier is 14M invocations a month; the one alarm is $0.10/month; logs are a few KB with 14-day retention; SNS email is free. Total ≈ **$0.10/month**.

## Deploy / update (owner-approved changes only)

Creates production AWS resources. Apply only after the owner signs off. Needs the `ulfhedinn-owner-alerts` stack's `TopicArn` and an S3 bucket for the code upload (any existing deploy-artifacts bucket in the account, e.g. the CDK bootstrap bucket).

```sh
bash infra/freshness-check/build.sh
aws cloudformation package --region us-east-1 \
  --template-file infra/freshness-check/template.yml \
  --s3-bucket <artifact bucket> --output-template-file /tmp/trmnl-freshness-packaged.yml
aws cloudformation deploy --region us-east-1 \
  --stack-name trmnl-school-menu-freshness-check \
  --template-file /tmp/trmnl-freshness-packaged.yml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides OwnerAlertsTopicArn=<TopicArn>
```

## Prove the email path (once, after deploy)

```sh
aws lambda invoke --region us-east-1 --function-name trmnl-school-menu-freshness-check \
  --cli-binary-format raw-in-base64-out --payload '{"testAlert":true}' /dev/stdout
```

Expect one email "TEST alert from the AWS freshness check". To prove a real failure alerts, point the function at a bad URL for one run (`--environment` via `aws lambda update-function-configuration` setting `SITE_URL=https://menu.ulfhedinn.net/nonexistent`, invoke with `{}`, expect a "down (HTTP 404)" email), then redeploy the stack to restore it.

Run the check by hand any time with `--payload '{}'`: `{"ok":true}` means green.
