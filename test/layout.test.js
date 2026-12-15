// Layout checks for every page variant. TRMNL shows the page on an 800x480 e-ink screen from a
// static host, so each variant must be a complete, fixed-size, self-contained document.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { render } = require('../generate.js');

const asApi = ({ data }) => ({ data: data.map(e => ({ ...e, setting: JSON.stringify(e.setting) })) });
const FIXTURES = {
  103752: asApi(require('./fixtures/breakfast-2026-12.json')),
  103751: asApi(require('./fixtures/lunch-2026-12.json')),
};

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = async (url) => {
    const [, menuId, year, month] = url.match(/menus\/(\d+)\/year\/(\d+)\/month\/(\d+)\//);
    const data = year === '2026' && month === '12' ? FIXTURES[menuId] : { data: [] };
    return { ok: true, status: 200, json: async () => structuredClone(data) };
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const at = (localIso) => new Date(`${localIso}-08:00`); // December is PST
const summer = (date) => new Date(`${date}T10:00:00-07:00`);

const VARIANTS = [
  ['school theme A', () => render(at('2026-12-03T09:00:00'), () => 0)],
  ['school theme B', () => render(at('2026-12-03T09:00:00'), () => 0.4)],
  ['school theme C', () => render(at('2026-12-03T09:00:00'), () => 0.8)],
  ['school theme A on a day off', () => render(at('2026-12-18T09:00:00'), () => 0)],
  ['school theme B on a day off', () => render(at('2026-12-18T09:00:00'), () => 0.4)],
  ['school theme C on a day off', () => render(at('2026-12-18T09:00:00'), () => 0.8)],
  ['school theme with a Wednesday banner', () => render(at('2026-12-02T09:00:00'), () => 0)],
  ['summer quest board 2026', () => render(summer('2026-07-15'))],
  ['summer quest board 2027', () => render(summer('2027-07-15'))],
];

for (const [name, build] of VARIANTS) {
  test(`${name}: complete fixed-size document`, async () => {
    const { html } = await build();
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.match(html, /<\/html>\s*$/);
    assert.match(html, /<meta name="viewport" content="width=800">/);
    assert.match(html, /body\s*\{[^}]*width:\s*800px;\s*height:\s*480px;/s, 'body must be exactly 800x480');
    assert.match(html, /overflow:\s*hidden/);
  });

  test(`${name}: self-contained (no network resources) and no leaked placeholders`, async () => {
    const { html } = await build();
    assert.doesNotMatch(html, /<script/i, 'e-ink page should not need scripts');
    assert.doesNotMatch(html, /<link[^>]+href/i, 'no external stylesheets');
    assert.doesNotMatch(html, /(src|href)=["']https?:/i, 'no external resources');
    assert.doesNotMatch(html, /url\(\s*["']?https?:/i);
    assert.doesNotMatch(html, /\bundefined\b|\bNaN\b|\[object Object\]|\bnull\b/, 'leaked JS value in page');
  });
}

test('the three school themes are distinct pages for the same menu', async () => {
  const pages = await Promise.all([0, 0.4, 0.8].map(r => render(at('2026-12-03T09:00:00'), () => r)));
  assert.equal(new Set(pages.map(p => p.html)).size, 3);
  for (const { html } of pages) assert.match(html, /Pork Carnitas Tacos/);
});

test('a day off renders in every theme with its date', async () => {
  for (const roll of [0, 0.4, 0.8]) {
    const { html } = await render(at('2026-12-17T14:00:00'), () => roll);
    assert.match(html, /Friday, December 18/, `theme roll ${roll}`);
  }
});

// Regression: closures have no categories, so the "no menu" guard used to fire first and every
// theme (and the summer board) printed "No menu posted" instead of the reason.
test('a day off shows the closure reason in every theme', async () => {
  for (const roll of [0, 0.4, 0.8]) {
    const { html } = await render(at('2026-12-17T14:00:00'), () => roll);
    assert.match(html, /Winter Break/, `theme roll ${roll}`);
  }
});

test('Student Store banner appears Wednesday and Thursday only', async () => {
  const wed = await render(at('2026-12-02T09:00:00'), () => 0);
  const thu = await render(at('2026-12-03T09:00:00'), () => 0);
  const tue = await render(at('2026-12-01T09:00:00'), () => 0);
  assert.match(wed.html, /Student Store tomorrow/);
  assert.match(thu.html, /Student Store today/);
  assert.doesNotMatch(tue.html, /Student Store/);
});

test('summer board shows the quest of the day and the star count', async () => {
  const { html, summary } = await render(summer('2026-07-15'));
  assert.match(summary, /Day 17 /);
  assert.match(html, /star/i);
});

test('summer 2027 renders the quest board, not a school theme', async () => {
  const { summary } = await render(summer('2027-07-15'));
  assert.match(summary, /^Combined Quest\+Menu \[2027-07-15\] — Day 17 /);
});
