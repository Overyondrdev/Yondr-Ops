// Layout check of the Ops dashboard (handbook 13: previews and text never overlap, no clipped text, no sideways
// scroll). Runs scripts/layout.mjs on every view, the drawers and a dialog at 375, 768, 1024, 1280 and 1440 px.
//
//   npm run dev                                  # local dev with DEV_EMAIL (README "Local development")
//   node scripts/layout-check.mjs                # http://localhost:8787; exit 1 with a list of problems
//   node scripts/layout-check.mjs --shots DIR    # also save a screenshot of each page and width (2x) into DIR
//   node scripts/layout-check.mjs --base URL     # another local address
//
// No dependency in package.json: it uses a Playwright installed globally (`npm i -g playwright` and
// `npx playwright install chromium`; Claude cloud sessions have it). Without one it prints how to install it and
// exits 0, so it never breaks `npm run check`. Local only: signed in by DEV_EMAIL; X-Dev-Email shows the staff view.
// Ops has no feedback widget, so the feedback-tab strip is not checked here (it is in the portals that embed it).
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { layoutProblems } from './layout.mjs';

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const BASE = arg('--base', 'http://localhost:8787');
const SHOTS = arg('--shots', null);
const WIDTHS = [375, 768, 1024, 1280, 1440];
const STAFF = 'cy.staff@overyondr.com'; // fictional (scripts/check.mjs)
const OPTS = {
  cards: '.card, .kpi, .stat, .theme, .approval, .check, .deploy, .chart, .wchart, .usage-grid > *, [data-card]',
  tabStrip: { wide: 0, narrow: 0 },
};

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  try { return req('playwright'); } catch {}
  try { return req(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright')); } catch {}
  return null;
}
const pw = loadPlaywright();
if (!pw) {
  console.log('layout check skipped: no global Playwright (npm i -g playwright && npx playwright install chromium)');
  process.exit(0);
}

// [label, hash, staff?, action]: action runs after the view has rendered (opens a drawer or a dialog).
const clickText = (text) => async (page) => { await page.getByRole('button', { name: text, exact: true }).first().click(); await page.waitForSelector('dialog[open]'); };
const PAGES = [
  ['overview', '#overview'], ['issues', '#issues'], ['issue drawer', '#issues/1'], ['new issue dialog', '#issues', false, clickText('New issue')],
  ['usage', '#usage'], ['ideas', '#ideas'], ['status', '#status'], ['sites & checks', '#checks'], ['mute dialog', '#checks', false, clickText('Mute')],
  ['errors', '#errors'], ['deploys', '#deploys'], ['auto-fixes', '#autofix'], ['auto-fix approval drawer', '#autofix/1'],
  ['backups', '#backups'], ['people', '#people'], ['keys', '#keys'], ['alerts', '#alerts'], ['settings', '#settings'],
  ['audit log', '#audit'], ['status (staff)', '/status', true],
];

async function settle(page) {
  await page.waitForFunction(() => !document.querySelector('#app .boot, #app .spinner'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
}

const browser = await pw.chromium.launch();
const problems = [];
try {
  for (const width of WIDTHS) {
    const viewport = { width, height: width < 700 ? 800 : 900 };
    for (const [label, path, staff, action] of PAGES) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1, extraHTTPHeaders: staff ? { 'X-Dev-Email': STAFF } : {} });
      const page = await ctx.newPage();
      // The shared directory picker comes from auth.overyondrdev.com; not needed for layout.
      await page.route('https://auth.overyondrdev.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
      try {
        await page.goto(BASE + (path.startsWith('#') ? '/' + path : path));
        await settle(page);
        if (action) { await action(page); await settle(page); }
        for (const p of await layoutProblems(page, OPTS)) problems.push(`${label} at ${width}px: ${p}`);
        if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${label.replace(/\W+/g, '-')}-${width}.png`), fullPage: true }); }
      } catch (e) {
        problems.push(`${label} at ${width}px: could not check (${e.message.split('\n')[0]})`);
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
if (problems.length) {
  console.log(`layout problems (${problems.length}):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`layout clean: ${PAGES.length} pages at ${WIDTHS.join(', ')} px`);
