#!/usr/bin/env node
/**
 * Fetches today's (or next school day's) breakfast & lunch menus from HealthePro
 * and generates a static index.html sized for TRMNL (800x480, e-ink friendly).
 *
 * Randomly picks one of three layout themes each run for variety.
 *
 * Run via GitHub Actions daily, output committed to gh-pages branch.
 */

const fs = require('fs');

const ORG_ID = 1184;
const BREAKFAST_MENU_ID = 103752;
const LUNCH_MENU_ID = 103751;
const TZ = 'America/Los_Angeles';

/** Get YYYY-MM-DD string in Pacific time */
function pacificDateStr(date) {
  return date.toLocaleDateString('en-CA', { timeZone: TZ });
}

/** Get year/month in Pacific time */
function pacificYearMonth(date) {
  const dateStr = pacificDateStr(date); // YYYY-MM-DD
  const [year, month] = dateStr.split('-').map(Number);
  return { year, month };
}

const FETCH_TIMEOUT_MS = 30_000;

/**
 * Fetch all menu entries for a given year/month.
 * Throws on a slow or failed request, or a response that isn't the expected shape,
 * so the scheduled run fails (and alerts the owner) instead of publishing a blank menu.
 */
async function fetchMonthEntries(menuId, year, month) {
  const url = `https://menus.healthepro.com/api/organizations/${ORG_ID}/menus/${menuId}/year/${year}/month/${month}/date_overwrites`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 400) {
    // HealthePro answers 400 {"message":""} for months it hasn't published (or has dropped).
    // That's an empty month, not an outage; any other 400 body is treated as a real error.
    const body = await res.json().catch(() => null);
    if (body && Object.keys(body).length === 1 && body.message === '') return [];
    throw new Error(`HealthePro menu API returned HTTP 400 for ${url}: ${JSON.stringify(body)}`);
  }
  if (!res.ok) throw new Error(`HealthePro menu API returned HTTP ${res.status} for ${url}`);
  const data = await res.json();
  if (!Array.isArray(data?.data)) throw new Error(`HealthePro menu format changed: no "data" array in ${url}`);
  return data.data;
}

/**
 * Entries exist but none yields a menu or a day off: the upstream format has changed.
 * (An empty month, like summer before menus are published, is fine.)
 */
function assertParseable(entries) {
  if (entries.length === 0) return;
  const usable = entries.some(e => {
    const parsed = parseSetting(e);
    return parsed && (parsed.noSchool || parsed.categories.length > 0);
  });
  if (!usable) {
    throw new Error(`HealthePro menu format changed: none of ${entries.length} entries has a menu or a day off`);
  }
}

/**
 * Parse a menu entry's setting into { categories, noSchool, noSchoolReason }.
 */
function parseSetting(entry) {
  let setting;
  try { setting = JSON.parse(entry.setting); } catch { return null; }

  if (setting.days_off?.status) {
    return { categories: [], noSchool: true, noSchoolReason: setting.days_off.description || 'No school today' };
  }

  const categories = [];
  let currentCat = null;
  for (const item of setting.current_display || []) {
    if (item.type === 'category') {
      currentCat = { name: item.name, items: [] };
      categories.push(currentCat);
    } else if (item.type === 'recipe' && currentCat) {
      currentCat.items.push(item.name);
    }
  }
  return { categories, noSchool: false };
}

/** Get Pacific hour (0-23) */
function pacificHour(date) {
  return parseInt(date.toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }));
}

/** Returns the day of week in Pacific time */
function todayDayPT(now = new Date()) {
  return now.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long' });
}

/**
 * Find the target date: today if there's a menu, otherwise the next school day.
 * After 1 PM PT, flips to show tomorrow's menu so families can plan ahead.
 * Returns { dateStr, isToday, isTomorrow, displayDate, entries: { breakfast, lunch } }
 */
async function findTargetMenu(now = new Date()) {
  const todayStr = pacificDateStr(now);
  const { year, month } = pacificYearMonth(now);

  // After 1 PM PT, show tomorrow's menu so families can plan ahead before school pickup
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = pacificDateStr(tomorrow);
  const cutoffStr = pacificHour(now) >= 13 ? tomorrowStr : todayStr;

  // Fetch both menus for this month (and next if needed)
  async function getEntriesForMenus(yr, mo) {
    const [bEntries, lEntries] = await Promise.all([
      fetchMonthEntries(BREAKFAST_MENU_ID, yr, mo),
      fetchMonthEntries(LUNCH_MENU_ID, yr, mo),
    ]);
    return { bEntries, lEntries };
  }

  let { bEntries, lEntries } = await getEntriesForMenus(year, month);

  // Also fetch next month if we might need it (last week of month)
  const dayOfMonth = parseInt(todayStr.split('-')[2]);
  if (dayOfMonth >= 25) {
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonthData = await getEntriesForMenus(nextYear, nextMonth);
    bEntries = [...bEntries, ...nextMonthData.bEntries];
    lEntries = [...lEntries, ...nextMonthData.lEntries];
  }

  assertParseable([...bEntries, ...lEntries]);

  // Find all dates that have a real menu (not a day-off, not empty)
  const menuDates = new Set();
  for (const e of bEntries) {
    const parsed = parseSetting(e);
    if (parsed && !parsed.noSchool && parsed.categories.length > 0) menuDates.add(e.day);
  }
  for (const e of lEntries) {
    const parsed = parseSetting(e);
    if (parsed && !parsed.noSchool && parsed.categories.length > 0) menuDates.add(e.day);
  }

  // Find target date: today (or tomorrow after 1 PM) or next available school day
  const sortedDates = [...menuDates].sort();
  const targetDate = sortedDates.find(d => d >= cutoffStr) || cutoffStr;
  const isToday = targetDate === todayStr;
  const isTomorrow = targetDate === tomorrowStr;

  const bEntry = bEntries.find(e => e.day === targetDate);
  const lEntry = lEntries.find(e => e.day === targetDate);

  return {
    dateStr: targetDate,
    isToday,
    isTomorrow,
    breakfast: bEntry ? parseSetting(bEntry) : { categories: [], noSchool: false, noEntry: true },
    lunch: lEntry ? parseSetting(lEntry) : { categories: [], noSchool: false, noEntry: true },
  };
}

// ─── Summer Quest Board ───────────────────────────────────────────────────────

/** First Monday of September (Labor Day) in the given year, as a day-of-month number. */
function laborDayOfMonth(year) {
  const sep1Weekday = new Date(Date.UTC(year, 8, 1)).getUTCDay(); // 0 = Sunday
  return 1 + ((8 - sep1Weekday) % 7);
}

/** True if we're in the extended Summer Quest period: June 21 – Labor Day, any year from 2026 on (2026: Sep 7) */
function isExtendedSummerPeriod(now = new Date()) {
  const [y, m, d] = pacificDateStr(now).split('-').map(Number);
  if (y < 2026) return false;
  if (m < 6 || m > 9) return false;
  if (m === 6 && d < 21) return false;
  if (m === 9 && d > laborDayOfMonth(y)) return false;
  return true;
}

const QUESTS = [
  // 🎨 Art & Craft
  { category: 'Art & Craft', icon: '🎨', quest: 'Draw a dragon', detail: 'Make it fierce — add treasure for it to guard!' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Make a bookmark', detail: 'Decorate it for your very favorite book.' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Design a superhero', detail: 'Draw their costume and invent their superpower.' },
  { category: 'Art & Craft', icon: '🎨', quest: "Draw a mermaid's house", detail: 'What furniture do mermaids have underwater?' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Make a paper crown', detail: 'Decorate it with gems, stars, and anything sparkly.' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Create a comic strip', detail: 'Tell a story in 4 panels. You choose the hero!' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Draw a map', detail: 'Map your house or neighborhood with secret spots.' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Design your dream room', detail: 'What would your perfect bedroom look like?' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Make paper animals', detail: 'Fold 3 different animals and give them silly names.' },
  { category: 'Art & Craft', icon: '🎨', quest: 'Draw a magical forest', detail: 'Fill it with creatures only you can see.' },
  // 🌿 Outdoor Adventure
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Find 3 kinds of bugs', detail: 'Look under rocks, in grass, and near flowers.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Collect 5 leaves', detail: 'Pick different shapes and make a collage.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Cloud watch for 5 minutes', detail: 'Draw 3 shapes you spotted in the sky.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Find something that smells nice', detail: 'No flowers allowed — find something surprising!' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Count bird sounds', detail: 'Sit quietly outside and count different calls.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Build a fairy house', detail: 'Use sticks, leaves, and pebbles. Tiny furniture is a bonus!' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Rainbow color hunt', detail: 'Find one thing in every color of the rainbow.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Find the biggest rock', detail: 'Carry it! How heavy is it? Draw it with a label.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Make a mud pie', detail: 'The messier, the better. Decorate with petals.' },
  { category: 'Outdoor Adventure', icon: '🌿', quest: 'Walk Kátur an extra block', detail: 'Let him choose the direction at every corner.' },
  // 📚 Learning & Brain
  { category: 'Learning & Brain', icon: '📚', quest: 'Learn a word in a new language', detail: 'Teach it to someone before the day is over.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Read for 20 minutes', detail: 'Pick the book YOU want — no rules on which.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Write a summer poem', detail: 'It can rhyme or not. 4 lines is plenty.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Learn 5 new spelling words', detail: 'Write a sentence with each one.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Write a letter to future you', detail: 'Seal it! Open it when summer ends.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Learn 3 planet names', detail: 'Find their order from the sun. Quiz someone!' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Write a story', detail: 'It must start: "One magical morning..."' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Memorize a short poem', detail: 'Recite it to someone from memory.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Draw a butterfly life cycle', detail: 'Egg → caterpillar → chrysalis → butterfly.' },
  { category: 'Learning & Brain', icon: '📚', quest: 'Count to 100 by 5s', detail: 'Time yourself. Can you beat 30 seconds?' },
  // 🍳 Kitchen Magic
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Make a fruit salad', detail: "Use at least 4 different fruits. You're the chef!" },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Help make breakfast', detail: 'Contribute at least one thing — eggs, toast, juice.' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Invent a sandwich', detail: 'Name it after yourself. Write down the recipe.' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Make lemonade', detail: 'From real lemons! Add something secret for flavor.' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Make a smoothie', detail: 'Only 3 ingredients allowed. Make it delicious.' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Build a snack tower', detail: 'Stack food as tall as you can — then eat it!' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Make ants on a log', detail: 'Celery + peanut butter + raisins. Classic!' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Set a fancy table', detail: 'Napkin folds, place cards, the works. Impress the family.' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Make a fruit kabob', detail: 'At least 5 pieces per stick. Make 2!' },
  { category: 'Kitchen Magic', icon: '🍳', quest: 'Decorate a cookie', detail: 'Use frosting and whatever toppings you can find.' },
  // 🌟 Kindness Mission
  { category: 'Kindness Mission', icon: '🌟', quest: 'Write a love note', detail: 'Tell someone exactly what you love about them.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Do a surprise chore', detail: "Clean something you didn't mess up. Don't tell anyone." },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Give Kátur extra love', detail: 'Long belly rub, extra treats, lots of cuddles.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Say 3 nice things', detail: 'Tell 3 different people one thing you love about them.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Draw art for a faraway person', detail: 'Mail it or send a photo. Make their day.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Share your favorite snack', detail: 'Offer some to everyone in the house first.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Make a card for a grandparent', detail: 'Draw something that will make them smile.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Say thank you creatively', detail: "No boring 'thanks' — make it funny or surprising." },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Help without being asked', detail: 'Notice something that needs doing and just do it.' },
  { category: 'Kindness Mission', icon: '🌟', quest: 'Compliment a stranger', detail: "A smile counts. Make someone's day a little better." },
  // 🔬 Science & Discovery
  { category: 'Science & Discovery', icon: '🔬', quest: 'Make a rainbow', detail: 'Put a glass of water in sunlight. Catch the colors!' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Volcano time!', detail: 'Baking soda + vinegar. Add food coloring for drama.' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Test paper airplanes', detail: 'Fold 3 designs. Which one flies the farthest?' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Make oobleck', detail: 'Cornstarch + water. Is it a liquid or a solid?' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Magnet hunt', detail: 'Count how many things a magnet sticks to in one room.' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Grow a sprout', detail: 'Put a bean in a wet paper towel. Check it tomorrow!' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Trace your shadow', detail: 'Trace it in the morning AND afternoon. What changed?' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Tiny world expedition', detail: 'Use a magnifying glass on 5 different things.' },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Weather forecaster', detail: "Predict tomorrow's weather. Check if you were right!" },
  { category: 'Science & Discovery', icon: '🔬', quest: 'Color-drinking flower', detail: 'Put a white flower in colored water. Wait and watch.' },
  // 🎮 Fun & Games
  { category: 'Fun & Games', icon: '🎮', quest: 'Invent a new game', detail: 'Write the rules. Teach it to at least one person.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Build the tallest tower', detail: 'Use only household items. No glue allowed!' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Make up a dance', detail: 'To your favorite song. Perform it for someone.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'I Spy challenge', detail: 'Play 3 rounds — you go first with the hardest one.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Build a blanket fort', detail: 'Read a whole book inside it. No peeking out.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Hot lava floor!', detail: 'Cross the living room without touching the ground.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Learn a magic trick', detail: 'Practice it until you can do it without laughing.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Backyard obstacle course', detail: 'Set it up, run it 3 times. Beat your own time!' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Play a board game', detail: 'Be a gracious winner AND a gracious loser. Both matter.' },
  { category: 'Fun & Games', icon: '🎮', quest: 'Put on a puppet show', detail: 'Make the puppets from socks. 3-minute performance!' },
];

const QUEST_INDEX = [
  39,  1, 35, 30, 42,  5, 19, 47, 22, 21,
  52, 57, 64, 25, 28, 20, 54, 36, 34, 56,
  18, 46, 27, 23, 26, 51, 11, 62, 50,  8,
  37,  7, 44,  0,  4, 60, 49, 69, 12, 63,
  32,  9, 29, 58, 17, 38, 24, 14, 41, 55,
  13, 16,  6, 53, 66, 33, 15, 65, 61, 67,
  59, 10, 48, 40, 31, 43, 45, 68,  3,  2,
];

function getQuestForDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const summerStart = new Date(y, 5, 29); // June 29 — first day of the quest (2026 started the same day)
  const today = new Date(y, m - 1, d);
  const daysSinceSummerStart = Math.max(0, Math.floor((today - summerStart) / 86400000));
  const quest = QUESTS[QUEST_INDEX[daysSinceSummerStart % QUEST_INDEX.length]];
  return { quest, summerDay: daysSinceSummerStart + 1 };
}

/** The date whose quest is "today": Pacific date, rolling over at 1 AM PT rather than midnight. */
function questDateStr(now = new Date()) {
  const ptHour = parseInt(now.toLocaleString('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }));
  const dateStr = pacificDateStr(now);
  if (ptHour >= 1) return dateStr;
  // Step back one calendar day in plain date arithmetic (UTC), independent of the runner's timezone.
  const [py, pm, pd] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(py, pm - 1, pd - 1)).toISOString().slice(0, 10);
}

// ─── Combined: Summer Quest + School Menu ─────────────────────────────────────

function buildCombinedHtml({ quest, summerDay, dateLabel, starsData, breakfast, lunch, menuHeading, updatedAt }) {
  const starCount = starsData?.total || 0;
  const starFooter = starCount > 0
    ? `⭐ ${starCount} star${starCount === 1 ? '' : 's'} earned! Keep going! ⭐`
    : '⭐ Complete your quest and earn a star! ⭐';

  function renderMenuSection(emoji, label, menu) {
    if (menu && menu.noSchool) {
      return `<div class="menu-section"><div class="menu-label">${emoji} ${label}</div><div class="menu-no-data">${menu.noSchoolReason || 'No school today'}</div></div>`;
    }
    if (!menu || menu.noEntry || menu.categories.length === 0) {
      return `<div class="menu-section"><div class="menu-label">${emoji} ${label}</div><div class="menu-no-data">No menu posted yet</div></div>`;
    }
    const cats = menu.categories.map(cat =>
      `<div class="menu-cat"><span class="menu-cat-name">${cat.name}</span><span class="menu-cat-items">${cat.items.join(' · ')}</span></div>`
    ).join('');
    return `<div class="menu-section"><div class="menu-label">${emoji} ${label}</div>${cats}</div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=800">
  <title>Aurora's Quest + Roy Cloud Menu</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: 800px; height: 480px;
      background: #fff; color: #000;
      font-family: 'Courier New', Courier, monospace;
      overflow: hidden;
      display: flex; flex-direction: column;
    }
    .top-bar {
      background: #000; color: #fff;
      padding: 9px 20px;
      display: flex; justify-content: space-between; align-items: center;
      font-size: 14px; font-weight: bold; letter-spacing: 0.1em; text-transform: uppercase;
      flex-shrink: 0;
    }
    .body { flex: 1; display: flex; overflow: hidden; }
    .quest-panel {
      width: 370px; flex-shrink: 0;
      border-right: 3px solid #000;
      display: flex; flex-direction: column;
      padding: 12px 18px 10px; gap: 10px;
    }
    .quest-cat {
      font-size: 11px; font-weight: bold; letter-spacing: 0.2em; text-transform: uppercase;
      border-bottom: 1px solid #000; padding-bottom: 6px;
      display: flex; justify-content: space-between; align-items: baseline;
    }
    .quest-day { font-weight: normal; font-size: 11px; letter-spacing: 0.05em; }
    .quest-text {
      font-size: 30px; font-weight: bold; line-height: 1.2;
      flex: 1; display: flex; align-items: center;
    }
    .quest-detail {
      font-size: 12px; color: #333; line-height: 1.5;
      border-top: 1px dashed #000; padding-top: 8px;
    }
    .menu-panel { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
    .menu-heading {
      font-size: 11px; font-weight: bold; letter-spacing: 0.15em; text-transform: uppercase;
      background: #000; color: #fff; padding: 5px 16px; flex-shrink: 0;
    }
    .menu-body {
      flex: 1; display: flex; flex-direction: column;
      padding: 8px 16px; gap: 4px; justify-content: space-evenly;
    }
    .menu-section { display: flex; flex-direction: column; gap: 3px; }
    .menu-label { font-size: 11px; font-weight: bold; letter-spacing: 0.15em; text-transform: uppercase; margin-bottom: 3px; }
    .menu-cat { display: flex; font-size: 12px; line-height: 1.4; gap: 6px; }
    .menu-cat-name { font-weight: bold; font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; min-width: 60px; flex-shrink: 0; padding-top: 1px; }
    .menu-cat-items { flex: 1; }
    .menu-no-data { font-size: 12px; font-style: italic; color: #555; }
    .menu-divider { border: none; border-top: 1px solid #000; flex-shrink: 0; }
    .footer {
      border-top: 2px solid #000; padding: 7px 20px;
      display: flex; justify-content: space-between; align-items: center;
      font-size: 11px; font-weight: bold; letter-spacing: 0.08em; text-transform: uppercase;
      flex-shrink: 0;
    }
    .footer-right { font-weight: normal; font-size: 10px; letter-spacing: 0.05em; }
  </style>
</head>
<body>
  <div class="top-bar">
    <span>✨ Aurora's Summer Quest ✨</span>
    <span>${dateLabel}</span>
  </div>
  <div class="body">
    <div class="quest-panel">
      <div class="quest-cat">
        <span>${quest.icon} ${quest.category}</span>
        <span class="quest-day">Day ${summerDay} ☀️</span>
      </div>
      <div class="quest-text">${quest.quest}</div>
      <div class="quest-detail">${quest.detail}</div>
    </div>
    <div class="menu-panel">
      <div class="menu-heading">Roy Cloud · ${menuHeading}</div>
      <div class="menu-body">
        ${renderMenuSection('🍳', 'Breakfast', breakfast)}
        <hr class="menu-divider">
        ${renderMenuSection('🍽️', 'Lunch', lunch)}
      </div>
    </div>
  </div>
  <div class="footer">
    <span>${starFooter}</span>
    <span class="footer-right">Updated ${updatedAt} PT · menu.ulfhedinn.net</span>
  </div>
</body>
</html>`;
}

// ─── Theme A: Stacked rows, left-bordered meal blocks ────────────────────────

function buildHtml_A({ heading, dayLabel, breakfast, lunch, updatedAt, reminderBanner }) {
  function renderMeal(label, emoji, menu) {
    if (menu && menu.noSchool) {
      return `<div class="meal-block"><div class="meal-title">${emoji} ${label}</div><p class="no-menu">🏫 ${menu.noSchoolReason || 'No school today'}</p></div>`;
    }
    if (!menu || menu.noEntry || menu.categories.length === 0) {
      return `<div class="meal-block"><div class="meal-title">${emoji} ${label}</div><p class="no-menu">No menu posted</p></div>`;
    }
    const rows = menu.categories.map(cat => `
      <div class="cat-row">
        <span class="cat-name">${cat.name}</span>
        <span class="cat-items">${cat.items.join(' · ')}</span>
      </div>`).join('');
    return `<div class="meal-block"><div class="meal-title">${emoji} ${label}</div><div class="cat-rows">${rows}</div></div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=800">
  <title>Roy Cloud Menu — ${dayLabel}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: 800px; height: 480px;
      background: #fff; color: #000;
      font-family: Georgia, serif;
      overflow: hidden;
      display: flex; flex-direction: column;
      padding: 14px 20px 10px;
    }
    .header {
      display: flex; justify-content: space-between; align-items: baseline;
      border-bottom: 3px solid #000;
      padding-bottom: 8px; margin-bottom: 12px;
    }
    .school { font-size: 22px; font-weight: bold; letter-spacing: 0.02em; text-transform: uppercase; }
    .date-label { font-size: 14px; font-style: italic; }
    .meals { display: flex; flex-direction: column; gap: 10px; flex: 1; }
    .meal-block { border-left: 4px solid #000; padding-left: 12px; }
    .meal-title { font-size: 13px; font-weight: bold; letter-spacing: 0.15em; text-transform: uppercase; margin-bottom: 6px; }
    .cat-rows { display: flex; flex-direction: column; gap: 3px; }
    .cat-row { display: flex; font-size: 13px; line-height: 1.4; }
    .cat-name { font-weight: bold; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; min-width: 72px; padding-top: 1px; flex-shrink: 0; }
    .cat-items { flex: 1; }
    .divider { border: none; border-top: 1px solid #000; margin: 4px 0; }
    .no-menu { font-size: 13px; font-style: italic; }
    footer { font-size: 10px; text-align: right; border-top: 1px solid #000; padding-top: 5px; margin-top: 6px; }
    .reminder-banner { background: #000; color: #fff; text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 0.05em; padding: 5px 12px; margin-bottom: 8px; }
  </style>
</head>
<body>
  <div class="header">
    <span class="school">Roy Cloud School</span>
    <span class="date-label">${heading}</span>
  </div>
  ${reminderBanner}
  <div class="meals">
    ${renderMeal('Breakfast', '🍳', breakfast)}
    <hr class="divider">
    ${renderMeal('Lunch', '🍽️', lunch)}
  </div>
  <footer>Updated ${updatedAt} PT &bull; menu.ulfhedinn.net</footer>
</body>
</html>`;
}

// ─── Theme B: Big entree focus, sides condensed ───────────────────────────────

function buildHtml_B({ heading, dayLabel, breakfast, lunch, updatedAt, reminderBanner }) {
  function splitMenu(menu) {
    if (!menu || menu.noEntry || menu.noSchool || menu.categories.length === 0) return { entrees: [], sides: [] };
    const entrees = [];
    const sides = [];
    for (const cat of menu.categories) {
      if (/entree/i.test(cat.name)) {
        entrees.push(...cat.items);
      } else {
        sides.push(...cat.items);
      }
    }
    return { entrees, sides };
  }

  function renderCol(label, emoji, menu) {
    if (menu && menu.noSchool) {
      return `<div class="col"><div class="col-title">${emoji} ${label}</div><p class="no-menu">🏫 ${menu.noSchoolReason || 'No school today'}</p></div>`;
    }
    if (!menu || menu.noEntry || menu.categories.length === 0) {
      return `<div class="col"><div class="col-title">${emoji} ${label}</div><p class="no-menu">No menu posted</p></div>`;
    }
    const { entrees, sides } = splitMenu(menu);
    const entreeHtml = entrees.map(e => `<div class="entree-item">${e}</div>`).join('');
    const sidesHtml = sides.length
      ? `<div class="also-label">Also available</div><div class="also-items">${sides.join(' · ')}</div>`
      : '';
    return `
      <div class="col">
        <div class="col-title">${emoji} ${label}</div>
        <div class="entrees">${entreeHtml}</div>
        ${sidesHtml}
      </div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=800">
  <title>Roy Cloud Menu — ${dayLabel}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: 800px; height: 480px;
      background: #fff; color: #000;
      font-family: Georgia, serif;
      overflow: hidden;
      display: flex; flex-direction: column;
      padding: 14px 20px 10px;
    }
    .header { text-align: center; border-bottom: 3px solid #000; padding-bottom: 8px; margin-bottom: 14px; }
    .day { font-size: 13px; letter-spacing: 0.2em; text-transform: uppercase; font-weight: bold; }
    .school { font-size: 18px; font-style: italic; }
    .cols { display: flex; gap: 0; flex: 1; }
    .col { flex: 1; display: flex; flex-direction: column; padding: 0 16px; }
    .col:first-child { border-right: 2px solid #000; padding-left: 0; }
    .col:last-child { padding-right: 0; }
    .col-title { font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; font-weight: bold; border-bottom: 1px solid #000; padding-bottom: 5px; margin-bottom: 10px; }
    .entrees { flex: 1; display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; }
    .entree-item { font-size: 20px; line-height: 1.25; font-weight: bold; }
    .also-label { font-size: 11px; letter-spacing: 0.15em; text-transform: uppercase; font-weight: bold; margin-bottom: 4px; border-top: 1px dashed #000; padding-top: 6px; }
    .also-items { font-size: 13px; line-height: 1.5; }
    .no-menu { font-size: 13px; font-style: italic; }
    footer { font-size: 10px; text-align: right; border-top: 1px solid #000; padding-top: 5px; margin-top: 8px; }
    .reminder-banner { background: #000; color: #fff; text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 0.05em; padding: 5px 12px; margin-bottom: 8px; }
  </style>
</head>
<body>
  <div class="header">
    <div class="day">${heading}</div>
    <div class="school">Roy Cloud School</div>
  </div>
  ${reminderBanner}
  <div class="cols">
    ${renderCol('Breakfast', '🍳', breakfast)}
    ${renderCol('Lunch', '🍽️', lunch)}
  </div>
  <footer>Updated ${updatedAt} PT &bull; menu.ulfhedinn.net</footer>
</body>
</html>`;
}

// ─── Theme C: Monospace table, pure black ────────────────────────────────────

function buildHtml_C({ heading, dayLabel, breakfast, lunch, updatedAt, reminderBanner }) {
  function renderMeal(label, menu) {
    if (menu && menu.noSchool) {
      return `<div class="cat-rows"><div class="cat-row"><span class="cat-name">Info</span><span class="sep">|</span><span class="cat-items">🏫 ${menu.noSchoolReason || 'No school today'}</span></div></div>`;
    }
    if (!menu || menu.noEntry || menu.categories.length === 0) {
      return `<div class="cat-rows"><div class="cat-row"><span class="cat-name">Info</span><span class="sep">|</span><span class="cat-items">No menu posted</span></div></div>`;
    }
    const rows = menu.categories.map(cat => `
      <div class="cat-row">
        <span class="cat-name">${cat.name}</span><span class="sep">|</span>
        <span class="cat-items">${cat.items.join(' / ')}</span>
      </div>`).join('');
    return `<div class="cat-rows">${rows}</div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=800">
  <title>Roy Cloud Menu — ${dayLabel}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: 800px; height: 480px;
      background: #fff; color: #000;
      font-family: 'Courier New', Courier, monospace;
      overflow: hidden;
      display: flex; flex-direction: column;
    }
    .top-bar {
      display: flex; justify-content: space-between; align-items: center;
      background: #000; color: #fff;
      padding: 8px 20px;
      font-size: 14px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: bold;
    }
    .content { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
    .meal-section { flex: 1; display: flex; flex-direction: column; }
    .meal-section:first-child { border-bottom: 3px double #000; }
    .meal-header {
      background: #000; color: #fff;
      font-size: 11px; font-weight: bold; letter-spacing: 0.2em; text-transform: uppercase;
      padding: 3px 20px;
    }
    .cat-rows { flex: 1; display: flex; flex-direction: column; justify-content: space-evenly; padding: 3px 20px; }
    .cat-row { display: flex; font-size: 12px; line-height: 1.35; border-bottom: 1px dotted #000; padding: 2px 0; }
    .cat-row:last-child { border-bottom: none; }
    .cat-name { min-width: 80px; font-weight: bold; text-transform: uppercase; font-size: 10px; letter-spacing: 0.1em; padding-top: 1px; flex-shrink: 0; }
    .sep { margin: 0 8px; flex-shrink: 0; }
    .cat-items { flex: 1; }
    footer { font-size: 9px; text-align: right; border-top: 2px solid #000; padding: 4px 20px; letter-spacing: 0.05em; text-transform: uppercase; }
    .reminder-banner { background: #000; color: #fff; text-align: center; font-size: 11px; font-weight: bold; letter-spacing: 0.15em; text-transform: uppercase; padding: 4px 20px; }
  </style>
</head>
<body>
  <div class="top-bar">
    <span>Roy Cloud School</span>
    <span>${heading}</span>
  </div>
  ${reminderBanner}
  <div class="content">
    <div class="meal-section">
      <div class="meal-header">/// Breakfast</div>
      ${renderMeal('Breakfast', breakfast)}
    </div>
    <div class="meal-section">
      <div class="meal-header">/// Lunch</div>
      ${renderMeal('Lunch', lunch)}
    </div>
  </div>
  <footer>Updated ${updatedAt} PT &bull; menu.ulfhedinn.net</footer>
</body>
</html>`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

/** "Monday, December 7" for a YYYY-MM-DD menu date */
function dayLabelFor(dateStr) {
  const [yr, mo, dy] = dateStr.split('-').map(Number);
  const menuDate = new Date(yr, mo - 1, dy, 12, 0, 0); // noon local, avoids DST edge
  return menuDate.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** Footer timestamp with the date, so a stale page is obvious on the device: "Fri, Dec 4, 11:00 AM" */
function updatedLabel(now) {
  return now.toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * Build the page for a given moment. Returns { html, summary } and writes nothing,
 * so tests can render against fixtures with a pinned clock.
 */
async function render(now = new Date(), random = Math.random) {
  if (isExtendedSummerPeriod(now)) {
    let starsData = { total: 0, log: [] };
    try { starsData = JSON.parse(fs.readFileSync('docs/stars.json', 'utf8')); } catch { /* no stars file yet: start at zero */ }

    const questDate = questDateStr(now);
    const { quest, summerDay } = getQuestForDate(questDate);
    const dateLabel = now.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
    const updatedAt = updatedLabel(now);

    // The school menu is often empty until school starts; that renders as "Coming Up".
    // A failed or malformed fetch throws, so the run fails and alerts instead of hiding it.
    const menuData = await findTargetMenu(now);
    const menuHeading = menuData.isToday ? 'Today' : menuData.isTomorrow ? 'Tomorrow' : 'Coming Up';
    const { breakfast, lunch } = menuData;

    const html = buildCombinedHtml({ quest, summerDay, dateLabel, starsData, breakfast, lunch, menuHeading, updatedAt });
    return { html, summary: `Combined Quest+Menu [${questDate}] — Day ${summerDay} — ${starsData.total} star(s)` };
  }

  const { dateStr, isToday, isTomorrow, breakfast, lunch } = await findTargetMenu(now);

  const dayLabel = dayLabelFor(dateStr);
  const heading = isToday ? `Today — ${dayLabel}` : isTomorrow ? `Tomorrow — ${dayLabel}` : `Coming up — ${dayLabel}`;
  const updatedAt = updatedLabel(now);

  const day = todayDayPT(now);
  const reminderBanner = day === 'Thursday'
    ? `<div class="reminder-banner">🛒 Student Store today — bring money!</div>`
    : day === 'Wednesday'
    ? `<div class="reminder-banner">🛒 Student Store tomorrow — bring money!</div>`
    : '';

  const themes = [buildHtml_A, buildHtml_B, buildHtml_C];
  const themeNames = ['A (stacked rows)', 'B (entree focus)', 'C (monospace)'];
  const pick = Math.floor(random() * themes.length);
  const html = themes[pick]({ heading, dayLabel, breakfast, lunch, updatedAt, reminderBanner });
  return { html, summary: `${heading} [theme ${themeNames[pick]}]` };
}

async function main() {
  const { html, summary } = await render();
  fs.writeFileSync('docs/index.html', html);
  console.log(`Generated docs/index.html — ${summary}`);
}

module.exports = { parseSetting, findTargetMenu, isExtendedSummerPeriod, getQuestForDate, questDateStr, QUESTS, render, dayLabelFor, updatedLabel, pacificDateStr, TZ };

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}
