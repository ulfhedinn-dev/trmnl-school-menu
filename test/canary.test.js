// Freshness canary against the saved Roy Cloud fixtures and a simulated menu.ulfhedinn.net.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { render } = require('../generate.js');
const { check } = require('../scripts/canary.js');

const asApi = ({ data }) => ({ data: data.map(e => ({ ...e, setting: JSON.stringify(e.setting) })) });
const MENUS = {
  103752: asApi(require('./fixtures/breakfast-2026-12.json')),
  103751: asApi(require('./fixtures/lunch-2026-12.json')),
};
const SITE = 'https://menu.example.test/';
const at = (localIso) => new Date(`${localIso}-08:00`);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Menu API serves the fixtures (or `menuStatus`); the site serves `page` (or `siteStatus`). */
function stub({ page = '', siteStatus = 200, menuStatus = 200 } = {}) {
  globalThis.fetch = async (url) => {
    if (url === SITE) return { ok: siteStatus < 400, status: siteStatus, text: async () => page };
    const [, menuId, year, month] = url.match(/menus\/(\d+)\/year\/(\d+)\/month\/(\d+)\//);
    const data = year === '2026' && month === '12' ? MENUS[menuId] : { data: [] };
    return { ok: menuStatus < 400, status: menuStatus, json: async () => structuredClone(data) };
  };
}

async function pageAt(when) {
  stub();
  return (await render(when, () => 0)).html;
}

const opts = { site: SITE, retryDelayMs: 0 };

test('passes when the page was updated today and shows the expected day', async () => {
  stub({ page: await pageAt(at('2026-12-03T01:00:00')) });
  assert.equal(await check(at('2026-12-03T07:40:00'), opts), null);
});

test('passes when the 1 AM run was late and the page is from yesterday afternoon', async () => {
  // Generated Wed 2 PM: "Tomorrow — Thursday, December 3". Still right on Thursday morning.
  stub({ page: await pageAt(at('2026-12-02T14:00:00')) });
  assert.equal(await check(at('2026-12-03T07:40:00'), opts), null);
});

test('flags a page that has not been updated for 3 days', async () => {
  const page = (await pageAt(at('2026-12-03T01:00:00'))).replace(/Updated Thu, Dec 3,/, 'Updated Mon, Nov 30,');
  stub({ page });
  assert.match(await check(at('2026-12-03T07:40:00'), opts), /stale: it was last updated Mon, Nov 30, .* 3 days ago/);
});

test('reads a December footer correctly in January', async () => {
  const page = (await pageAt(at('2026-12-03T01:00:00'))).replace(/Updated Thu, Dec 3,/, 'Updated Wed, Dec 30,');
  stub({ page });
  assert.match(await check(new Date('2027-01-04T07:40:00-08:00'), opts), /5 days ago/);
});

test('flags a page with no footer date', async () => {
  stub({ page: '<html><body>menu</body></html>' });
  assert.match(await check(at('2026-12-03T07:40:00'), opts), /no "Updated" date/);
});

test('does not mistake December 15 for December 1', async () => {
  const page = (await pageAt(at('2026-12-03T01:00:00'))).replaceAll('Thursday, December 3', 'Thursday, December 31');
  stub({ page });
  assert.match(await check(at('2026-12-03T07:40:00'), opts), /doesn't show Thursday, December 3,/);
});

test('flags a page showing the wrong day', async () => {
  const page = (await pageAt(at('2026-12-03T01:00:00'))).replaceAll('Thursday, December 3', 'Friday, December 4');
  stub({ page });
  assert.match(await check(at('2026-12-03T07:40:00'), opts), /doesn't show Thursday, December 3/);
});

test('flags the site being down', async () => {
  stub({ siteStatus: 503 });
  assert.match(await check(at('2026-12-03T07:40:00'), opts), /is down \(HTTP 503\)/);
});

test('flags a menu source problem before checking the page', async () => {
  stub({ menuStatus: 500 });
  assert.match(await check(at('2026-12-03T07:40:00'), opts), /Menu source problem: .*HTTP 500/);
});

test('after 1 PM a page still showing today passes (late canary run, update not yet run)', async () => {
  stub({ page: await pageAt(at('2026-12-03T10:00:00')) });
  assert.equal(await check(at('2026-12-03T13:20:00'), opts), null);
});

test('after 1 PM a page already showing tomorrow passes', async () => {
  stub({ page: await pageAt(at('2026-12-03T13:05:00')) });
  assert.equal(await check(at('2026-12-03T13:20:00'), opts), null);
});

test('after 1 PM a page showing neither day is flagged', async () => {
  const page = (await pageAt(at('2026-12-03T10:00:00'))).replaceAll('Thursday, December 3', 'Monday, December 7');
  stub({ page });
  assert.match(await check(at('2026-12-03T13:20:00'), opts), /doesn't show Thursday, December 3 or Friday, December 4/);
});
