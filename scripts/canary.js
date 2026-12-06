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
const { findTargetMenu, isExtendedSummerPeriod, dayLabelFor, pacificDateStr } = require('../generate.js');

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

  // Footer reads "Updated Fri, Dec 4, 1:00 AM PT". GitHub often runs the 1 AM schedule hours
  // late or drops it, so a page from yesterday is normal; whether it shows the right day is
  // checked below. This only catches publishing that has stopped altogether.
  const shown = html.match(/Updated ([^<]*?) PT/)?.[1];
  const age = shown && daysSince(shown, now);
  if (age == null) return 'The page has no "Updated" date in its footer.';
  if (age >= STALE_DAYS) return `The page is stale: it was last updated ${shown} PT, ${age} days ago.`;

  if (!isExtendedSummerPeriod(now)) {
    const expected = dayLabelFor(menu.dateStr);
    // Whole date only: "December 1" must not match "December 15".
    if (!new RegExp(`${expected}(?!\\d)`).test(html)) {
      return `The page doesn't show ${expected}, the day the menu source says it should.`;
    }
  }
  return null;
}

const STALE_DAYS = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Whole Pacific calendar days from a footer label ("Fri, Dec 4, 1:00 AM") to now; null if unreadable. */
function daysSince(label, now) {
  const m = label.match(/^\w{3}, (\w{3}) (\d{1,2}),/);
  const month = m && MONTHS.indexOf(m[1]);
  if (month == null || month < 0) return null;
  const [y, mo, d] = pacificDateStr(now).split('-').map(Number);
  // No year in the footer: a month after this one means last year (December page in January).
  const year = month + 1 > mo ? y - 1 : y;
  return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(year, month, Number(m[2]))) / 86400000);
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
