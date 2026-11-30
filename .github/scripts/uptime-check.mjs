// Checks the live shop the way a shopper would, not just that the server answers: the storefront answers
// 200 for any address (the single-page app rewrite), so a status code alone proves nothing.
// Exits non-zero with a reason per failed check, which fails the workflow and emails the repository owner.
//
//   SITE_URL=https://shop.example.com [API_HEALTH_URL=https://shop.example.com/api/health/ready] \
//     node .github/scripts/uptime-check.mjs
import puppeteer from 'puppeteer-core';

const site = (process.env.SITE_URL || '').replace(/\/$/, '');
const apiHealth = process.env.API_HEALTH_URL;
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
if (!site) throw new Error('Set SITE_URL');

const failures = [];
const check = async (name, run) => {
  const started = Date.now();
  try {
    await run();
    console.log(`ok    ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name}: ${error.message}`);
  }
};
const fetchWithTimeout = (url, ms = 15000) => fetch(url, { signal: AbortSignal.timeout(ms), redirect: 'follow' });

await check('robots.txt is the real file', async () => {
  const res = await fetchWithTimeout(`${site}/robots.txt`);
  const text = await res.text();
  if (res.status !== 200 || !text.includes('User-agent:')) throw new Error(`status ${res.status}, starts "${text.slice(0, 40)}"`);
});

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
for (const [path, minProducts] of [['/', 4], ['/shop', 4]]) {
  await check(`${path} renders products`, async () => {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      const res = await page.goto(site + path, { waitUntil: 'networkidle2', timeout: 45000 });
      if (!res || res.status() !== 200) throw new Error(`status ${res?.status()}`);
      try {
        await page.waitForFunction((n) => document.querySelectorAll('main a[href^="/product/"]').length >= n, { timeout: 20000 }, minProducts);
      } catch {
        throw new Error(`no products after 20 s${errors.length ? `; page errors: ${errors.slice(0, 2).join(' | ')}` : ''}`);
      }
      const blank = await page.evaluate(() => document.getElementById('root')?.childElementCount === 0);
      if (blank) throw new Error('the page rendered nothing');
      const crashed = await page.evaluate(() => /Something went wrong/.test(document.body.innerText));
      if (crashed) throw new Error('the error page is showing');
      if (errors.length) throw new Error(`page errors: ${errors.slice(0, 2).join(' | ')}`);
    } finally {
      await page.close();
    }
  });
}
await browser.close();

if (apiHealth) {
  await check('API is ready', async () => {
    const res = await fetchWithTimeout(apiHealth);
    const body = await res.text();
    // Require the API's own answer: a 200 with HTML would mean the request never reached the API.
    if (res.status !== 200 || !body.includes('"status":"ok"')) throw new Error(`status ${res.status}, body "${body.slice(0, 120)}"`);
  });
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\nAll checks passed.');
