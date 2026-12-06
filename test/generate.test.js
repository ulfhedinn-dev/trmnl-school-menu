// Parser and render tests against saved Roy Cloud (HealthePro) responses.
// Fixtures are trimmed copies of the real December 2026 API output (only the
// fields generate.js reads). The API sends each entry's `setting` as a JSON
// string; the fixtures store it as an object for readability and the stub
// below re-serializes it. If the upstream format changes, refresh them and
// expect these tests to tell you what broke.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { parseSetting, findTargetMenu, render } = require('../generate.js');

/** Shape a fixture like the live API response: `setting` as a JSON string. */
const asApi = ({ data }) => ({ data: data.map(e => ({ ...e, setting: JSON.stringify(e.setting) })) });

const FIXTURES = {
  103752: asApi(require('./fixtures/breakfast-2026-12.json')),
  103751: asApi(require('./fixtures/lunch-2026-12.json')),
};

const realFetch = globalThis.fetch;
let requests;

/**
 * Serve fixtures for December 2026; every other month is empty (like summer).
 * `status` simulates an HTTP error; `transform` rewrites the December payload.
 */
function stubFetch({ empty = false, status = 200, transform = (d) => d, otherMonths = null } = {}) {
  requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    const [, menuId, year, month] = url.match(/menus\/(\d+)\/year\/(\d+)\/month\/(\d+)\//);
    const december = !empty && year === '2026' && month === '12';
    if (!december && otherMonths) return { ok: false, status: otherMonths.status, json: async () => otherMonths.body };
    const data = december ? transform(structuredClone(FIXTURES[menuId])) : { data: [] };
    return { ok: status < 400, status, json: async () => structuredClone(data) };
  };
}

beforeEach(() => stubFetch());
afterEach(() => { globalThis.fetch = realFetch; });

// 2026-12 is PST (UTC-8).
const at = (localIso) => new Date(`${localIso}-08:00`);

test('parseSetting reads categories and recipes from a school day', () => {
  const entry = FIXTURES[103751].data.find(e => e.day === '2026-12-03');
  const parsed = parseSetting(entry);
  assert.equal(parsed.noSchool, false);
  assert.ok(parsed.categories.length > 0, 'expected at least one category');
  assert.equal(parsed.categories[0].name, 'Lunch Entree');
  assert.ok(parsed.categories[0].items.includes('Oven Roasted Pork Carnitas Tacos'));
  for (const cat of parsed.categories) assert.ok(cat.items.length > 0, `category ${cat.name} has no items`);
});

test('parseSetting reports days off with their reason', () => {
  const entry = FIXTURES[103752].data.find(e => e.day === '2026-12-18');
  assert.deepEqual(parseSetting(entry), { categories: [], noSchool: true, noSchoolReason: 'Winter Break' });
});

test('parseSetting returns null for an unparseable setting', () => {
  assert.equal(parseSetting({ day: '2026-12-03', setting: 'not json' }), null);
});

test('morning shows today', async () => {
  const menu = await findTargetMenu(at('2026-12-03T09:00:00'));
  assert.equal(menu.dateStr, '2026-12-03');
  assert.equal(menu.isToday, true);
  assert.equal(menu.breakfast.categories[0].name, 'Breakfast Entree');
});

test('after 1 PM flips to tomorrow', async () => {
  const menu = await findTargetMenu(at('2026-12-03T13:00:00'));
  assert.equal(menu.dateStr, '2026-12-04');
  assert.equal(menu.isTomorrow, true);
});

test('Friday afternoon skips the weekend to Monday', async () => {
  const menu = await findTargetMenu(at('2026-12-04T14:00:00'));
  assert.equal(menu.dateStr, '2026-12-07');
  assert.equal(menu.isToday, false);
  assert.equal(menu.isTomorrow, false);
});

test('a day off ahead shows the closure reason', async () => {
  const menu = await findTargetMenu(at('2026-12-17T14:00:00'));
  assert.equal(menu.dateStr, '2026-12-18');
  assert.equal(menu.lunch.noSchool, true);
  assert.equal(menu.lunch.noSchoolReason, 'Winter Break');
});

test('late in the month also fetches next month', async () => {
  await findTargetMenu(at('2026-12-28T09:00:00'));
  assert.ok(requests.some(u => u.includes('/year/2027/month/1/')), 'expected a January 2027 request');
});

for (const [label, roll] of [['A', 0], ['B', 0.4], ['C', 0.8]]) {
  test(`school mode renders theme ${label} with the menu`, async () => {
    const { html, summary } = await render(at('2026-12-03T09:00:00'), () => roll);
    assert.match(summary, new RegExp(`theme ${label} `));
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.match(html, /<\/html>\s*$/);
    assert.match(html, /Pork Carnitas Tacos/);
    assert.match(html, /Thursday, December 3/);
  });
}

test('summer mode renders the quest board when no menu is published', async () => {
  stubFetch({ empty: true });
  const { html, summary } = await render(new Date('2026-07-15T10:00:00-07:00'));
  assert.match(summary, /Combined Quest\+Menu \[2026-07-15\]/);
  assert.match(html, /<\/html>\s*$/);
});

test('an HTTP error from the menu API fails instead of rendering a blank menu', async () => {
  stubFetch({ status: 503 });
  await assert.rejects(findTargetMenu(at('2026-12-03T09:00:00')), /HTTP 503/);
});

test('a response without a data array is reported as a format change', async () => {
  stubFetch({ transform: () => ({ items: [] }) });
  await assert.rejects(findTargetMenu(at('2026-12-03T09:00:00')), /format changed/);
});

test('entries that no longer parse into menus are reported as a format change', async () => {
  // e.g. HealthePro renames current_display: every entry parses but yields nothing.
  stubFetch({
    transform: ({ data }) => ({ data: data.map(e => ({ ...e, setting: JSON.stringify({ display_items: [] }) })) }),
  });
  await assert.rejects(findTargetMenu(at('2026-12-03T09:00:00')), /format changed/);
});

test('summer mode fails loudly when the menu API is down', async () => {
  stubFetch({ status: 500 });
  await assert.rejects(render(new Date('2026-07-15T10:00:00-07:00')), /HTTP 500/);
});

test('summer 1 AM rollover steps back exactly one day', async () => {
  stubFetch({ empty: true });
  const { summary } = await render(new Date('2026-07-15T00:30:00-07:00'));
  assert.match(summary, /\[2026-07-14\]/);
});

test('the footer shows the date as well as the time', async () => {
  const { html } = await render(at('2026-12-03T09:00:00'), () => 0);
  assert.match(html, /Updated Thu, Dec 3, 9:00\sAM PT/);
});

test('an unpublished next month (HTTP 400 {"message":""}) counts as empty', async () => {
  // The live API answers this way for months it hasn't published yet (seen for Feb 2027).
  stubFetch({ otherMonths: { status: 400, body: { message: '' } } });
  const menu = await findTargetMenu(at('2026-12-28T09:00:00'));
  assert.ok(requests.some(u => u.includes('/year/2027/month/1/')));
  assert.equal(menu.dateStr, '2026-12-28');
});

test('any other HTTP 400 is still an error', async () => {
  stubFetch({ otherMonths: { status: 400, body: { message: 'Invalid organization' } } });
  await assert.rejects(findTargetMenu(at('2026-12-28T09:00:00')), /HTTP 400 .*Invalid organization/);
});
