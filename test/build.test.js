// End-to-end: run `node generate.js` the way the scheduled workflow does and check the file it writes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PRELOAD = path.join(__dirname, 'helpers', 'stub-fetch-preload.js');

function build(env) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'trmnl-build-'));
  fs.mkdirSync(path.join(cwd, 'docs'));
  fs.writeFileSync(path.join(cwd, 'docs', 'stars.json'), JSON.stringify({ total: 3, log: [] }));
  const result = spawnSync(process.execPath, ['--require', PRELOAD, path.join(ROOT, 'generate.js')], {
    cwd, encoding: 'utf8', env: { ...process.env, ...env },
  });
  const indexPath = path.join(cwd, 'docs', 'index.html');
  const html = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : null;
  fs.rmSync(cwd, { recursive: true, force: true });
  return { ...result, html };
}

test('school day: writes docs/index.html with the day\'s menu', () => {
  const r = build({ FAKE_NOW: '2026-12-03T09:00:00-08:00' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Generated docs\/index\.html — Today — Thursday, December 3/);
  assert.match(r.html, /^<!DOCTYPE html>/i);
  assert.match(r.html, /Pork Carnitas Tacos/);
});

test('summer: writes the quest board using the stars file', () => {
  const r = build({ FAKE_NOW: '2027-07-15T10:00:00-07:00' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Combined Quest\+Menu \[2027-07-15\] — Day 17 — 3 star\(s\)/);
  assert.match(r.html, /3 stars earned/);
});

test('menu API failure: exits non-zero and does not write a blank page', () => {
  const r = build({ FAKE_NOW: '2026-12-03T09:00:00-08:00', FAKE_FETCH_STATUS: '503' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /HTTP 503/);
  assert.equal(r.html, null);
});
