// scripts/award-star.js: the star log must record the quest the page showed that day.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { awardStar, assertDate } = require('../scripts/award-star.js');
const { getQuestForDate } = require('../generate.js');

let dir;
let starPath;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stars-'));
  starPath = path.join(dir, 'stars.json');
  fs.writeFileSync(starPath, JSON.stringify({ total: 0, log: [] }, null, 2) + '\n');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const read = () => JSON.parse(fs.readFileSync(starPath, 'utf8'));

test('awards the quest generate.js shows for that date', () => {
  const { awarded, total, entry } = awardStar({ dateStr: '2026-07-19', starPath });
  const { quest } = getQuestForDate('2026-07-19');
  assert.equal(awarded, true);
  assert.equal(total, 1);
  assert.deepEqual(entry, { date: '2026-07-19', quest: quest.quest, category: quest.category, icon: quest.icon });
  assert.deepEqual(read(), { total: 1, log: [entry] });
});

test('regression: the star is for the page quest, not a day-of-year lookup', () => {
  // The old inline workflow script indexed its own copy of the list by day of year,
  // which gave "Write a love note" here while the page showed "Make a bookmark".
  const { entry } = awardStar({ dateStr: '2026-06-30', starPath });
  assert.equal(entry.quest, 'Make a bookmark');
});

test('is idempotent per date', () => {
  awardStar({ dateStr: '2026-07-01', starPath });
  const again = awardStar({ dateStr: '2026-07-01', starPath });
  assert.equal(again.awarded, false);
  assert.equal(again.total, 1);
  assert.equal(read().log.length, 1);
});

test('keeps earlier entries and counts up', () => {
  awardStar({ dateStr: '2026-07-01', starPath });
  const second = awardStar({ dateStr: '2026-07-02', starPath });
  assert.equal(second.total, 2);
  assert.deepEqual(read().log.map(e => e.date), ['2026-07-01', '2026-07-02']);
});

test('works for a 2027 date', () => {
  const { entry } = awardStar({ dateStr: '2027-07-04', starPath });
  assert.equal(entry.quest, getQuestForDate('2027-07-04').quest.quest);
});

test('rejects malformed and impossible dates and leaves the file alone', () => {
  const before = fs.readFileSync(starPath, 'utf8');
  for (const bad of ['', 'tomorrow', '2026-7-1', '2026-02-30', '2026-13-01', '07/01/2026']) {
    assert.throws(() => awardStar({ dateStr: bad, starPath }), /Invalid date/, bad);
  }
  assert.equal(fs.readFileSync(starPath, 'utf8'), before);
  assert.doesNotThrow(() => assertDate('2028-02-29'));
});

test('a missing or corrupt stars file is an error, not a silent reset', () => {
  fs.writeFileSync(starPath, 'not json');
  assert.throws(() => awardStar({ dateStr: '2026-07-01', starPath }));
  assert.throws(() => awardStar({ dateStr: '2026-07-01', starPath: path.join(dir, 'missing.json') }));
});

test('CLI: explicit date argument, then "already has a star", then bad date exit code', () => {
  // The CLI writes docs/stars.json in the repo, so run it against a copy of the tree layout.
  const root = path.join(__dirname, '..');
  const work = path.join(dir, 'repo');
  fs.mkdirSync(path.join(work, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(work, 'scripts'));
  for (const f of ['generate.js', 'scripts/award-star.js']) fs.copyFileSync(path.join(root, f), path.join(work, f));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(work, 'node_modules'));
  fs.writeFileSync(path.join(work, 'docs', 'stars.json'), JSON.stringify({ total: 5, log: [] }));
  const run = (...args) => spawnSync(process.execPath, ['scripts/award-star.js', ...args], { cwd: work, encoding: 'utf8', env: { ...process.env, INPUT_DATE: '' } });

  const first = run('2026-07-02');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Star #6 awarded for 2026-07-02: \[.+\] .+/);

  const second = run('2026-07-02');
  assert.equal(second.status, 0);
  assert.match(second.stdout, /Already has a star for 2026-07-02/);

  const bad = run('nonsense');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Invalid date/);
});
