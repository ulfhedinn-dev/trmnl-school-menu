#!/usr/bin/env bash
# Email the owner through the shared `ulfhedinn-owner-alerts` SNS topic.
# Usage: owner_alert.sh <subject> <message>
#
# Needs AWS credentials for a role allowed sns:Publish on the topic (the calling workflow
# assumes it via OIDC, from `main` only) and OWNER_ALERTS_TOPIC_ARN. GitHub's own failure
# emails go to whoever triggered the run (usually the bot), so this is the owner's alert path.
# Topic and role: infra/owner-alerts.yml in ulfhedinn-dev/wordle-blog.
set -euo pipefail

SUBJECT="${1:?subject required}"
MESSAGE="${2:?message required}"
RUN_URL="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-ulfhedinn-dev/trmnl-school-menu}/actions/runs/${GITHUB_RUN_ID:-}"

if [ -z "${OWNER_ALERTS_TOPIC_ARN:-}" ]; then
  echo "::error::OWNER_ALERTS_TOPIC_ARN is not set, so this alert did NOT reach the owner: ${SUBJECT}"
  exit 1
fi

# SNS email subjects are limited to 100 characters.
aws sns publish \
  --topic-arn "$OWNER_ALERTS_TOPIC_ARN" \
  --subject "${SUBJECT:0:100}" \
  --message "$(printf '%s\n\nRun: %s\n' "$MESSAGE" "$RUN_URL")" \
  >/dev/null
echo "Alert sent to the owner: ${SUBJECT}"
