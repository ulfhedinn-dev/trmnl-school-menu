#!/usr/bin/env node
/**
 * Freshness canary: is menu.ulfhedinn.net up, still being published (footer date
 * under 3 days old), and showing the day generate.js would pick? Also proves the
 * HealthePro menu source still loads and parses (findTargetMenu throws on HTTP errors
 * and format changes).
 *
 * Usage: node scripts/canary.js [site_url]
 * Exits 1 with a one-line reason as the last line of output if anything is wrong.
 */
const { findTargetMenu, isExtendedSummerPeriod, dayLabelFor, pacificDateStr, TZ } = require('../generate.js');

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
  let menus;
  try {
    // From 1 PM Pacific generate.js picks tomorrow, but the page only changes at the next
    // update run (often hours late). Until then, the pre-flip day is still correct.
    const times = afterFlip(now) ? [beforeFlip(now), now] : [now];
    menus = await Promise.all(times.map(t => findTargetMenu(t)));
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
    const expected = [...new Set(menus.map(m => dayLabelFor(m.dateStr)))];
    // Whole date only: "December 1" must not match "December 15".
    if (!expected.some(label => new RegExp(`${label}(?!\\d)`).test(html))) {
      return `The page doesn't show ${expected.join(' or ')}, the day the menu source says it should.`;
    }
  }
  return null;
}

/** Pacific hour and minute of a moment */
function pacificTime(now) {
  const [h, m] = now.toLocaleTimeString('en-US', { timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
  return { h: h % 24, m };
}

function afterFlip(now) {
  return pacificTime(now).h >= 13;
}

/** 12:59 PM Pacific on the same day as `now` (which is after 1 PM) */
function beforeFlip(now) {
  const { h, m } = pacificTime(now);
  return new Date(now.getTime() - ((h - 12) * 60 + (m - 59)) * 60_000);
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
      console.log(`OK: ${SITE} is up, recently updated, and shows the expected menu day.`);
    },
    (e) => { console.log(`Canary crashed: ${e.message}`); process.exit(1); },
  );
}

module.exports = { check };
