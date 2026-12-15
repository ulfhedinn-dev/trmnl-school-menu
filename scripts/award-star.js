#!/usr/bin/env node
/**
 * Awards the Summer Quest star for a day: appends the day's quest to docs/stars.json.
 * Called by .github/workflows/award-star.yml. The quest comes from generate.js's
 * getQuestForDate, so the starred quest is always the one the TRMNL page showed that day.
 *
 * Usage: node scripts/award-star.js [YYYY-MM-DD]   (INPUT_DATE env also accepted;
 * default is the page's "today": Pacific date with the 1 AM rollover)
 */

const fs = require('fs');
const path = require('path');
const { getQuestForDate, questDateStr } = require('../generate.js');

const STARS_PATH = path.join(__dirname, '..', 'docs', 'stars.json');

function assertDate(dateStr) {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? new Date(`${dateStr}T00:00:00Z`) : null;
  const ok = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(dateStr);
  if (!ok) throw new Error(`Invalid date "${dateStr}" (expected a real YYYY-MM-DD date)`);
}

/**
 * Record a star for dateStr in the stars file. Returns { awarded, total, entry }.
 * Idempotent: a date that already has a star is left alone (awarded: false).
 */
function awardStar({ dateStr, starPath = STARS_PATH }) {
  assertDate(dateStr);
  const { quest } = getQuestForDate(dateStr);
  const data = JSON.parse(fs.readFileSync(starPath, 'utf8'));

  if (data.log.some(e => e.date === dateStr)) {
    return { awarded: false, total: data.total, entry: data.log.find(e => e.date === dateStr) };
  }

  const entry = { date: dateStr, quest: quest.quest, category: quest.category, icon: quest.icon };
  data.total += 1;
  data.log.push(entry);
  fs.writeFileSync(starPath, JSON.stringify(data, null, 2) + '\n');
  return { awarded: true, total: data.total, entry };
}

function main() {
  const dateStr = (process.argv[2] || process.env.INPUT_DATE || '').trim() || questDateStr(new Date());
  const { awarded, total, entry } = awardStar({ dateStr });
  if (!awarded) {
    console.log(`Already has a star for ${dateStr} — skipping.`);
    return;
  }
  console.log(`Star #${total} awarded for ${dateStr}: [${entry.category}] ${entry.quest}`);
}

module.exports = { awardStar, assertDate };

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
