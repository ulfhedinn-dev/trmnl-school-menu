// Summer Quest period and quest-of-the-day rules. These must keep working every year,
// not just summer 2026 (the period used to be hardcoded to 2026).
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { isExtendedSummerPeriod, getQuestForDate, questDateStr, QUESTS } = require('../generate.js');

// Summer is PDT (UTC-7). Noon avoids any date-boundary ambiguity.
const noon = (date) => new Date(`${date}T12:00:00-07:00`);

test('summer 2026 runs June 21 through Labor Day (Sep 7)', () => {
  assert.equal(isExtendedSummerPeriod(noon('2026-06-20')), false);
  assert.equal(isExtendedSummerPeriod(noon('2026-06-21')), true);
  assert.equal(isExtendedSummerPeriod(noon('2026-07-15')), true);
  assert.equal(isExtendedSummerPeriod(noon('2026-09-07')), true);
  assert.equal(isExtendedSummerPeriod(noon('2026-09-08')), false);
});

test('summer 2027 also gets the quest board (Labor Day is Sep 6)', () => {
  assert.equal(isExtendedSummerPeriod(noon('2027-06-20')), false);
  assert.equal(isExtendedSummerPeriod(noon('2027-06-21')), true);
  assert.equal(isExtendedSummerPeriod(noon('2027-07-15')), true);
  assert.equal(isExtendedSummerPeriod(noon('2027-09-06')), true);
  assert.equal(isExtendedSummerPeriod(noon('2027-09-07')), false);
});

test('Labor Day is the first Monday of September in later years', () => {
  // 2028: Sep 4, 2029: Sep 3, 2030: Sep 2, 2031: Sep 1.
  for (const [year, day] of [[2028, 4], [2029, 3], [2030, 2], [2031, 1]]) {
    assert.equal(isExtendedSummerPeriod(noon(`${year}-09-${String(day).padStart(2, '0')}`)), true, `${year}-09-${day} is Labor Day`);
    assert.equal(isExtendedSummerPeriod(noon(`${year}-09-${String(day + 1).padStart(2, '0')}`)), false, `day after Labor Day ${year}`);
  }
});

test('school year months are never summer', () => {
  for (const date of ['2026-05-31', '2026-10-01', '2026-12-03', '2027-01-15', '2027-03-10']) {
    assert.equal(isExtendedSummerPeriod(noon(date)), false, date);
  }
});

test('dates before 2026 are not summer quest dates', () => {
  assert.equal(isExtendedSummerPeriod(noon('2025-07-15')), false);
});

test('the period is judged in Pacific time, not UTC', () => {
  // 01:00 UTC on Sep 8 is still Sep 7 in Pacific: the last day of summer 2026.
  assert.equal(isExtendedSummerPeriod(new Date('2026-09-08T01:00:00Z')), true);
  // 06:59 UTC on Jun 21 is still Jun 20 in Pacific.
  assert.equal(isExtendedSummerPeriod(new Date('2026-06-21T06:59:00Z')), false);
});

test('quest of the day: the first day is June 29 and each day advances', () => {
  const first = getQuestForDate('2026-06-29');
  assert.equal(first.summerDay, 1);
  assert.equal(first.quest.quest, 'Decorate a cookie'); // QUEST_INDEX[0]
  assert.equal(getQuestForDate('2026-06-30').summerDay, 2);
  assert.equal(getQuestForDate('2026-06-30').quest.quest, 'Make a bookmark'); // QUEST_INDEX[1]
});

test('days before June 29 clamp to day 1', () => {
  assert.equal(getQuestForDate('2026-06-22').summerDay, 1);
});

test('the quest list repeats after a full cycle', () => {
  const a = getQuestForDate('2026-06-29');
  const b = getQuestForDate('2026-09-07'); // 70 days later
  assert.equal(b.summerDay, 71);
  assert.equal(b.quest, a.quest);
});

test('every quest is used exactly once per cycle', () => {
  const seen = new Set();
  for (let i = 0; i < QUESTS.length; i++) {
    const date = new Date(Date.UTC(2026, 5, 29 + i)).toISOString().slice(0, 10);
    seen.add(getQuestForDate(date).quest.quest);
  }
  assert.equal(seen.size, QUESTS.length);
});

test('summer 2027 starts again at day 1 on June 29, 2027', () => {
  const first = getQuestForDate('2027-06-29');
  assert.equal(first.summerDay, 1);
  assert.equal(first.quest.quest, 'Decorate a cookie');
});

test('questDateStr rolls over at 1 AM Pacific, not midnight', () => {
  assert.equal(questDateStr(new Date('2026-07-15T00:30:00-07:00')), '2026-07-14');
  assert.equal(questDateStr(new Date('2026-07-15T01:00:00-07:00')), '2026-07-15');
  assert.equal(questDateStr(new Date('2026-07-15T23:59:00-07:00')), '2026-07-15');
});

test('questDateStr steps back across month and year boundaries', () => {
  assert.equal(questDateStr(new Date('2026-08-01T00:10:00-07:00')), '2026-07-31');
  assert.equal(questDateStr(new Date('2027-01-01T00:10:00-08:00')), '2026-12-31');
});
