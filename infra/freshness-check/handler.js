/**
 * AWS Lambda entry point for the external freshness check. It runs the same checks as the
 * GitHub canary (scripts/canary.js: menu source parses, site is up, footer under 3 days old,
 * page shows the right day) but from EventBridge, so a dropped or late GitHub schedule can't
 * hide a stale page. On a problem it emails the owner through the shared
 * `ulfhedinn-owner-alerts` SNS topic.
 *
 * Environment: TOPIC_ARN (required), SITE_URL (optional, defaults to the live site).
 * Test the email path: invoke with {"testAlert": true} (skips the check).
 */
// build.sh copies the canary next to this file; in the repo it lives two levels up.
let canary;
try { canary = require('./scripts/canary.js'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; canary = require('../../scripts/canary.js'); }
const { check } = canary;

// The nodejs22.x runtime bundles the AWS SDK v3; load it lazily so tests don't need it.
async function publish(params) {
  const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');
  await new SNSClient({}).send(new PublishCommand(params));
}

function createHandler({ runCheck = check, send = publish } = {}) {
  async function alert(subject, message) {
    await send({
      TopicArn: process.env.TOPIC_ARN,
      Subject: subject.slice(0, 99), // SNS email subjects must be under 100 characters
      Message: `${message}\n\nSent by the external AWS check (Lambda ${process.env.AWS_LAMBDA_FUNCTION_NAME}), which runs independently of GitHub Actions.`,
    });
  }

  return async (event = {}) => {
    if (event.testAlert === true) {
      await alert('trmnl-school-menu: TEST alert from the AWS freshness check (no action needed)',
        'This is a test of the external AWS freshness check email path. No action needed.');
      return { ok: true, test: true };
    }

    let problem;
    try {
      problem = await runCheck(new Date(), process.env.SITE_URL ? { site: process.env.SITE_URL } : undefined);
    } catch (e) {
      problem = `Canary crashed: ${e.message}`;
    }
    if (problem) {
      // If publishing fails this throws, the invocation errors, and the Errors alarm backstops it.
      await alert(`trmnl-school-menu (AWS check): ${problem}`,
        `${problem} The TRMNL display may be showing an old or wrong menu. Check https://menu.ulfhedinn.net and the latest 'Update School Menu' run on GitHub.`);
      return { ok: false, problem };
    }
    return { ok: true };
  };
}

module.exports = { handler: createHandler(), createHandler };
