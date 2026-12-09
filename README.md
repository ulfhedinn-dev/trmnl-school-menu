# TRMNL School Menu

Displays the day's breakfast and lunch menus from Roy Cloud School on a TRMNL e-ink display.

**Live page:** https://menu.ulfhedinn.net (GitHub Pages, served from `docs/`; `docs/CNAME` sets the domain)

## How it works

1. **`update-menu.yml`** (GitHub Actions) runs `generate.js` on a schedule (times in UTC):
   - `08:00` every day: 1 AM PDT / midnight PST. Daily refresh (and the summer quest rollover).
   - `18:00` weekdays: 11 AM PDT / 10 AM PST.
   - `21:00` weekdays: 2 PM PDT / 1 PM PST. `generate.js` switches to **tomorrow's** menu from 1 PM Pacific, so this run publishes it (at 1 PM in winter, about 2 PM in summer) and families can plan pickup.
2. `generate.js` fetches the menus from the HealthePro JSON API (`menus.healthepro.com`, no auth), picks the target day (today, or tomorrow after 1 PM, or the next school day), and writes `docs/index.html`, sized for TRMNL (800×480, black and white). School closures show the reason from the calendar.
3. The workflow commits `docs/index.html` to `main`, and GitHub Pages republishes it within a few minutes.
4. TRMNL's **Website** plugin polls https://menu.ulfhedinn.net about every 2 hours.

The footer shows when the page was generated ("Updated Fri, Dec 4, 1:00 AM PT"), so a stale page is visible on the device. There's no server: see `AGENTS.md` for why it must stay a static site.

## Deploys

There is no separate deploy step: whatever is on `main` in `docs/index.html` is live.

- **Code changes** go through a pull request. The `ci` workflow (ESLint plus `node:test` parser and render tests against saved menu fixtures in `test/fixtures/`) must pass before merging. The next scheduled `update-menu` run then publishes a page built with the new code. To publish sooner, run **Update School Menu** manually (Actions → Update School Menu → Run workflow).
- **Menu updates** are commits by the bot (`update-menu.yml`, and `award-star.yml` for summer quest stars). Both share the `publish-main` concurrency group, so only one publishes at a time, and both rebase before pushing.

## Rolling back

Revert the bad commit on `main` (`git revert <sha>` via a PR, or GitHub's **Revert** button on the merged PR). Pages republishes the previous `docs/index.html`. If the problem is in `generate.js`, run **Update School Menu** after the revert so the page is rebuilt with the old code.

## Monitoring and alerts

Alerts email the owner through the shared `ulfhedinn-owner-alerts` SNS topic (defined in `ulfhedinn-dev/wordle-blog` `infra/owner-alerts.yml`). The workflows sign in to AWS with GitHub OIDC from `main` only, using a role that can only publish to that topic. They need two repository **variables**: `OWNER_ALERTS_ROLE_ARN` and `OWNER_ALERTS_TOPIC_ARN`. If those are missing, the alert step fails loudly ("did NOT reach the owner").

| Alert subject starts with | Sent by | Means |
|---|---|---|
| `trmnl-school-menu: menu update failed` | `update-menu.yml`, when any run on `main` fails (scheduled or manual) | The page wasn't updated. Usually the HealthePro API is down or slow, or its format changed. |
| `trmnl-school-menu: Menu source problem: …` | `canary.yml` | The HealthePro API errored, timed out, or returned data `generate.js` can't parse. |
| `trmnl-school-menu: https://menu.ulfhedinn.net/ is down …` | `canary.yml` | The site didn't return 200 (Pages or DNS). |
| `trmnl-school-menu: The page is stale …` | `canary.yml` | The footer date is 3 or more days old: publishing has stopped. (GitHub often runs the 1 AM schedule hours late, so a page from yesterday is normal as long as it shows the right day.) |
| `trmnl-school-menu: The page has no "Updated" date …` | `canary.yml` | The page doesn't look like one `generate.js` made (wrong content served). |
| `trmnl-school-menu: The page doesn't show …` | `canary.yml` | The page shows a different day than the menu source says it should. |
| `trmnl-school-menu: Canary crashed …` | `canary.yml` | The check itself hit an unexpected error; see the run log. |
| `trmnl-school-menu: TEST alert from a manual run …` | `canary.yml` with **test_alert** | A test you started; no action needed. |

Months HealthePro hasn't published yet (it answers HTTP 400 `{"message":""}`) count as empty, not as an outage.

The **freshness canary** (`canary.yml`) runs on weekdays at 15:40 and 19:40 UTC (7:40 and 11:40 AM PST / 8:40 AM and 12:40 PM PDT), normally before the 1 PM flip; after 1 PM it accepts either today or tomorrow until the next update run publishes. To check the email path, run **Freshness canary** manually from `main` with **test_alert** ticked.

The canary above depends on GitHub's scheduler, which has skipped runs and run hours late (Dec 7-9, 2026). So the same checks also run from AWS on a weekday schedule, independent of GitHub: see `infra/freshness-check/README.md`. Its alerts have the subject prefix `trmnl-school-menu (AWS check): ` followed by the same reasons as in the table.

### When an alert arrives

1. Open the run linked in the email and read the failing step's log.
2. **HealthePro down or slow** (HTTP 5xx, timeout): nothing to do; the next scheduled run retries. Run **Update School Menu** manually once it's back if you don't want to wait.
3. **Format changed** ("HealthePro menu format changed"): save a fresh response, e.g. `curl -s https://menus.healthepro.com/api/organizations/1184/menus/103751/year/<yyyy>/month/<m>/date_overwrites`, compare it with `test/fixtures/`, update `parseSetting` in `generate.js` and the fixtures in a PR, and let `ci` prove it.
4. **Site down**: check https://www.githubstatus.com (Pages) and the repo's Settings → Pages.
5. **Stale or wrong-day page**: check the latest **Update School Menu** runs. GitHub sometimes delays or drops scheduled runs; run it manually.

## Branch protection

None, by the owner's decision (ULF-380). GitHub's ruleset UI rejects the Actions app as a bypass actor, and the menu bot pushes to `main` with `GITHUB_TOKEN`, so a required-check rule would block publishing. Code changes still go through pull requests by convention, and `ci` runs on them.

## Local development

```bash
npm ci
npm run lint
npm test               # parser, render and canary tests (no network)
node generate.js       # fetches live menus, writes docs/index.html
open docs/index.html
node scripts/canary.js # checks the live site, as the canary does
```

## Files

| File | Purpose |
|------|---------|
| `generate.js` | Fetches menus and generates the static HTML |
| `docs/index.html` | Generated output (committed by the bot) |
| `docs/stars.json` | Summer quest star log (written by `award-star.yml`) |
| `.github/workflows/update-menu.yml` | Scheduled generate and publish; emails the owner on failure |
| `.github/workflows/ci.yml` | Lint and tests on PRs and on pushes to `main` |
| `.github/workflows/canary.yml` | School-day freshness canary; emails the owner on failure |
| `.github/workflows/award-star.yml` | Manual: record a summer quest star |
| `.github/scripts/owner_alert.sh` | Sends an owner alert to the SNS topic (used by the workflows) |
| `infra/freshness-check/` | External AWS freshness check (Lambda + EventBridge, CloudFormation); see its README |
| `.nvmrc` | Node version for CI and the canary |
| `scripts/canary.js` | The canary's checks |
| `server.js` | Legacy Express server, **not deployed and must not be** (see `AGENTS.md`); kept for reference |
