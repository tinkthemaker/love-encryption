// End-to-end test for file encryption: drive the real app in headless Chrome,
// lock a file, save it, unlock the saved copy and compare the bytes.
//
// Run with: node tests/file-e2e.js [URL]   (default http://localhost:8000/)
// Needs puppeteer-core and Chrome, like e2e.js. See tests/README.md.
const puppeteer = require('puppeteer-core');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME = process.env.PUPPETEER_EXECUTABLE_PATH
  || process.env.CIPHER_E2E_CHROME
  || [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find(p => fs.existsSync(p));
const URL = process.argv[2] || process.env.CIPHER_E2E_URL || 'http://localhost:8000/';
const SIZE = Number(process.env.CIPHER_E2E_FILE_BYTES) || 3 * 1024 * 1024;

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cipher-file-e2e-'));
  const downloads = path.join(dir, 'downloads');
  fs.mkdirSync(downloads);
  const original = path.join(dir, 'beach day.jpg');
  const bytes = crypto.randomBytes(SIZE);
  fs.writeFileSync(original, bytes);

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  let pass = 0, fail = 0;
  const check = (name, cond, extra = '') => {
    if (cond) { pass++; console.log(`  PASS: ${name}`); }
    else { fail++; console.log(`  FAIL: ${name} ${extra}`); }
  };

  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (/Content Security Policy/i.test(m.text())) errors.push(m.text());
    });
    const cdp = await browser.target().createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

    const click = sel => page.evaluate(s => document.querySelector(s).click(), sel);
    const text = sel => page.$eval(sel, el => el.textContent);
    const shown = sel => page.$eval(sel, el => el.offsetParent !== null);
    const pick = async (id, file) => (await page.$(`#${id}Input`)).uploadFile(file);
    const status = re => page.waitForFunction(
      src => new RegExp(src).test(document.querySelector('#status').textContent), { timeout: 60000 }, re.source);
    const modal = () => page.waitForSelector('#resultOverlay.active', { timeout: 60000 });
    const closed = () => page.waitForSelector('#resultOverlay:not(.active)');
    const saved = async name => {
      const p = path.join(downloads, name);
      for (let i = 0; i < 300; i++) {
        if (fs.existsSync(p) && !fs.readdirSync(downloads).some(f => f.endsWith('.crdownload'))) return p;
        await new Promise(r => setTimeout(r, 100));
      }
      throw new Error(`${name} was never saved; found ${fs.readdirSync(downloads)}`);
    };

    await page.goto(URL, { waitUntil: 'networkidle0' });

    console.log('=== Encrypt a file ===');
    await page.type('#pass', 'correct horse battery');
    await page.type('#pt', 'a half-typed note');
    await pick('encFile', original);
    check('Chosen file replaces the message box', await shown('#encFileChip') && !(await shown('#pt')));
    check('File name shown', (await text('#encFileChip .file-name')) === 'beach day.jpg');
    await click('#encryptBtn');
    await modal();
    check('Result shows a neutral name', (await text('#resultFile .file-name')) === 'secret.cipher');
    check('Text actions hidden', !(await shown('#resultCopyBtn')) && !(await shown('#resultContent')));
    await click('#resultSaveFileBtn');
    const locked = await saved('secret.cipher');
    check('Saved file does not contain the original name', !fs.readFileSync(locked).includes('beach day'));
    await click('#resultDoneBtn');
    await closed();
    check('Typed message comes back after saving',
      await shown('#pt') && (await page.$eval('#pt', el => el.value)) === 'a half-typed note');

    console.log('\n=== Decrypt it ===');
    await click('#nav-decrypt');
    await pick('decFile', original);
    await click('#decryptBtn');
    await status(/wasn.t encrypted with Cipher/);
    check('A file that is not locked is explained', true);

    await click('#decFileRemove');
    await pick('decFile', locked);
    await page.$eval('#pass', el => { el.value = 'wrong'; });
    await click('#decryptBtn');
    await status(/Check the passphrase/);
    check('Wrong passphrase is explained', await shown('#decFileChip'));

    await page.$eval('#pass', el => { el.value = 'correct horse battery'; });
    await click('#decryptBtn');
    await modal();
    check('Original name restored', (await text('#resultFile .file-name')) === 'beach day.jpg');
    await click('#resultSaveFileBtn');
    const unlocked = await saved('beach day.jpg');
    check('Bytes match the original', fs.readFileSync(unlocked).equals(bytes));
    await click('#resultDoneBtn');
    await closed();

    console.log('\n=== Messages still work afterwards ===');
    await click('#nav-encrypt');
    await click('#encryptBtn');
    await modal();
    check('Text result is back to normal',
      await shown('#resultContent') && await shown('#resultCopyBtn') && !(await shown('#resultSaveFileBtn'))
      && (await page.$eval('#resultContent', el => el.value)).includes('BEGIN SECRET MESSAGE'));
    await click('#resultDoneBtn');
    await closed();

    console.log('\n=== Drag and drop ===');
    const drop = (sel, n) => page.evaluate((s, count) => {
      const dt = new DataTransfer();
      for (let i = 0; i < count; i++) dt.items.add(new File(['hi'], `drop${i}.txt`));
      const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
      document.querySelector(s).dispatchEvent(ev);
      return ev.defaultPrevented;
    }, sel, n);
    check('A missed drop does not leave the page', await drop('header', 1) && !(await shown('#encFileChip')));
    await drop('.compose', 2);
    check('Two files at once are refused', /One file/.test(await text('#status')) && !(await shown('#encFileChip')));
    await drop('.compose', 1);
    check('A dropped file is chosen', (await text('#encFileChip .file-name')) === 'drop0.txt');
    await click('#clearAllBtn');
    await click('#clearAllBtn');
    check('Clear All removes the file', !(await shown('#encFileChip')) && await shown('#pt'));

    check('No page or CSP errors', errors.length === 0, errors.join(' | '));
    console.log(`\n${pass} passed, ${fail} failed`);
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (fail > 0) process.exit(1);
}

main().catch(e => {
  console.error('Fatal:', e.stack);
  process.exit(1);
});
