// End-to-end check of the Excel trip import in a real browser:
// download template → fill in → upload → review (count, places, routes) → confirm → export starts.
//
//   npm run build && npm run e2e:import       (uses installed Chrome; set VET_BROWSER=msedge for Edge)
//   VET_URL=http://localhost:5173 npm run e2e:import
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { chromium } from 'playwright-core';

const OUT = join(import.meta.dirname, 'out');
mkdirSync(OUT, { recursive: true });

let server;
let url = process.env.VET_URL;
if (!url) {
  url = 'http://localhost:4173';
  server = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { shell: true, stdio: 'pipe' });
  const deadline = Date.now() + 30_000;
  while (true) {
    try {
      if ((await fetch(url)).ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('preview server did not start');
    await new Promise((r) => setTimeout(r, 300));
  }
}

const step = (msg) => console.log(`\n▸ ${msg}`);
const errors = [];
const browser = await chromium.launch({
  channel: process.env.VET_BROWSER ?? 'chrome',
  headless: !process.env.VET_HEADED,
  args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

  step(`open ${url}`);
  await page.goto(url);
  await page.waitForFunction(() => !document.body.innerText.includes('LOADING MAP'), null, { timeout: 30_000 });

  step('download the template');
  await page.getByTestId('open-import').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-template').click()]);
  const templatePath = join(OUT, download.suggestedFilename());
  await download.saveAs(templatePath);
  console.log(`  saved ${templatePath}`);

  step('fill it in (the 3rd trip skips Huế → Đà Nẵng, so a connecting leg is expected)');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(templatePath));
  const ws = wb.getWorksheet('Trips');
  const choices = ws.getCell('C2').dataValidation.formulae[0].replace(/"/g, '').split(',');
  console.log(`  dropdown: ${choices.join(' | ')}`);
  const choice = (word) => choices.find((c) => c.includes(word));
  const trips = [
    ['Hà Nội', 'Hải Phòng', choice('Car'), '10/2025', '07:30', '09:30'],
    ['Hải Phòng', 'Huế', choice('Train'), '10/2025', '13:00', ''],
    ['Đà Nẵng', 'Hội An', choice('Motorbike'), '10/2025', '', ''],
    ['Hội An', 'Thành phố Hồ Chí Minh', choice('Airplane'), '11/2025', '18:00', '19:20'],
  ];
  trips.forEach((t, i) => (ws.getRow(i + 2).values = t));
  const filledPath = join(OUT, 'trips-filled.xlsx');
  writeFileSync(filledPath, Buffer.from(await wb.xlsx.writeBuffer()));

  step('upload and review');
  await page.getByTestId('import-file').setInputFiles(filledPath);
  await page.getByTestId('import-trip-count').waitFor({ timeout: 20_000 });
  const count = await page.getByTestId('import-trip-count').innerText();
  console.log(`  trips counted: ${count}`);
  if (count !== String(trips.length)) throw new Error(`expected ${trips.length} trips, saw ${count}`);

  const confirm = page.getByTestId('import-confirm');
  await page.waitForFunction(
    () => {
      const button = document.querySelector('[data-testid="import-confirm"]');
      const text = document.querySelector('[data-testid="import-dialog"]')?.textContent ?? '';
      return (button && !button.disabled) || /attention/.test(text);
    },
    null,
    { timeout: 120_000 },
  );
  await page.screenshot({ path: join(OUT, 'import-review.png') });
  const rows = await page.getByTestId('import-row').allInnerTexts();
  rows.forEach((r) => console.log(`  ${r.replace(/\s+/g, ' ')}`));
  const doubtful = await page.getByTestId('import-doubtful').allInnerTexts();
  doubtful.forEach((d) => console.log(`  note: ${d}`));
  if (await confirm.isDisabled()) throw new Error('import review reports problems — see import-review.png');
  const dialogText = await page.getByTestId('import-dialog').innerText();
  if (!/5 legs \(incl\. 1 connecting\)/.test(dialogText)) throw new Error('expected 5 legs with 1 connecting leg');

  step('confirm → the journey loads and the export starts');
  await confirm.click();
  await page.getByTestId('export-dialog').waitFor({ timeout: 15_000 });
  // Chosen stops render as buttons ("From: Hà Nội, … Click to change.").
  const stops = await page.locator('aside button[aria-label$="Click to change."]').count();
  console.log(`  journey has ${stops} stops`);
  if (stops !== 6) throw new Error(`expected 6 stops (5 legs), saw ${stops}`);
  await page.waitForFunction(
    () => Number.parseInt(document.querySelector('[data-testid="export-percent"]')?.textContent ?? '0', 10) >= 1,
    null,
    { timeout: 120_000 },
  );
  console.log(`  export running: ${await page.getByTestId('export-percent').innerText()}`);
  await page.screenshot({ path: join(OUT, 'import-export.png') });

  if (errors.length) console.log(`\n  console errors:\n  ${errors.join('\n  ')}`);
  console.log('\n✓ import e2e passed');
} finally {
  await browser.close();
  server?.kill();
}
