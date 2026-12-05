#!/usr/bin/env node
/**
 * Freshness canary: is menu.ulfhedinn.net up, updated today, and showing the day
 * generate.js would pick right now? Also proves the HealthePro menu source still
 * loads and parses (findTargetMenu throws on HTTP errors and format changes).
 *
 * Usage: node scripts/canary.js [site_url]
 * Exits 1 with a one-line reason as the last line of output if anything is wrong.
 * Run it before 1 PM Pacific: after that generate.js flips to tomorrow, but the page
 * only regenerates at the next scheduled run.
 */
const { findTargetMenu, isExtendedSummerPeriod, dayLabelFor, updatedLabel } = require('../generate.js');

const SITE = process.argv[2] || 'https://menu.ulfhedinn.net/';

async function fetchPage(url, retryDelayMs) {
  // Retry once: one network blip shouldn't email the owner.
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { 'cache-control': 'no-cache' } });
      if (res.ok) return await res.text();
      if (attempt >= 2) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (attempt >= 2) throw e;
    }
    await new Promise(r => setTimeout(r, retryDelayMs));
  }
}

async function check(now = new Date(), { site = SITE, retryDelayMs = 10_000 } = {}) {
  let menu;
  try {
    menu = await findTargetMenu(now);
  } catch (e) {
    return `Menu source problem: ${e.message}`;
  }

  let html;
  try {
    html = await fetchPage(site, retryDelayMs);
  } catch (e) {
    return `${site} is down (${e.message}).`;
  }

  // Footer reads "Updated Fri, Dec 4, 1:00 AM PT"; the 1 AM PT run refreshes it every day.
  const today = updatedLabel(now).split(',').slice(0, 2).join(',');
  if (!html.includes(`Updated ${today},`)) {
    const shown = html.match(/Updated ([^<]*?) PT/)?.[1] || 'unknown';
    return `The page is stale: it was last updated ${shown}, not today (${today}).`;
  }

  if (!isExtendedSummerPeriod(now)) {
    const expected = dayLabelFor(menu.dateStr);
    if (!html.includes(expected)) {
      return `The page doesn't show ${expected}, the day the menu source says it should.`;
    }
  }
  return null;
}

if (require.main === module) {
  check().then(
    (problem) => {
      if (problem) { console.log(problem); process.exit(1); }
      console.log(`OK: ${SITE} is up, updated today, and shows the expected menu day.`);
    },
    (e) => { console.log(`Canary crashed: ${e.message}`); process.exit(1); },
  );
}

module.exports = { check };
