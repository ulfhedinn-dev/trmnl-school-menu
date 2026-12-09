const test = require('node:test');
const assert = require('node:assert');
const { createHandler } = require('../infra/freshness-check/handler.js');

function setup(runCheck) {
  const sent = [];
  process.env.TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:ulfhedinn-owner-alerts';
  return { sent, handler: createHandler({ runCheck, send: async (p) => { sent.push(p); } }) };
}

test('healthy page sends nothing', async () => {
  const { sent, handler } = setup(async () => null);
  assert.deepStrictEqual(await handler({}), { ok: true });
  assert.strictEqual(sent.length, 0);
});

test('a problem emails the owner once, with a short subject', async () => {
  const { sent, handler } = setup(async () => `The page is stale: ${'x'.repeat(200)}`);
  const res = await handler({});
  assert.strictEqual(res.ok, false);
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].Subject.startsWith('trmnl-school-menu (AWS check): The page is stale'));
  assert.ok(sent[0].Subject.length < 100);
  assert.strictEqual(sent[0].TopicArn, process.env.TOPIC_ARN);
});

test('a crash in the check is reported as a problem, not swallowed', async () => {
  const { sent, handler } = setup(async () => { throw new Error('boom'); });
  const res = await handler({});
  assert.strictEqual(res.ok, false);
  assert.match(sent[0].Subject, /Canary crashed: boom/);
});

test('testAlert skips the check and sends a test email', async () => {
  const { sent, handler } = setup(async () => { throw new Error('must not run'); });
  assert.deepStrictEqual(await handler({ testAlert: true }), { ok: true, test: true });
  assert.match(sent[0].Subject, /TEST alert/);
});

test('a failed publish rejects, so the Errors alarm fires', async () => {
  process.env.TOPIC_ARN = 'x';
  const handler = createHandler({ runCheck: async () => 'down', send: async () => { throw new Error('AccessDenied'); } });
  await assert.rejects(handler({}), /AccessDenied/);
});
