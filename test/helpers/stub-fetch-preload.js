// Preload for spawned `node generate.js` runs (test/build.test.js): serves the saved December 2026
// fixtures instead of calling HealthePro, and pins "now" to FAKE_NOW (ISO string).
const asApi = ({ data }) => ({ data: data.map(e => ({ ...e, setting: JSON.stringify(e.setting) })) });
const FIXTURES = {
  103752: asApi(require('../fixtures/breakfast-2026-12.json')),
  103751: asApi(require('../fixtures/lunch-2026-12.json')),
};

if (process.env.FAKE_FETCH_STATUS) {
  globalThis.fetch = async () => ({ ok: false, status: Number(process.env.FAKE_FETCH_STATUS), json: async () => ({}) });
} else {
  globalThis.fetch = async (url) => {
    const [, menuId, year, month] = url.match(/menus\/(\d+)\/year\/(\d+)\/month\/(\d+)\//);
    const data = year === '2026' && month === '12' ? FIXTURES[menuId] : { data: [] };
    return { ok: true, status: 200, json: async () => structuredClone(data) };
  };
}

const RealDate = Date;
const fakeNow = new RealDate(process.env.FAKE_NOW).getTime();
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [fakeNow])); }
  static now() { return fakeNow; }
};
