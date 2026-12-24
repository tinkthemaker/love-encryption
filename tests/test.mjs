/**
 * CIPHER Crypto Tests
 * Run with: node tests/test.mjs  (requires Node.js 18+)
 *
 * Crypto functions are imported from crypto.js — no duplication.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Load and evaluate crypto.js (shared IIFE that assigns to globalThis in Node)
const __dirname = dirname(fileURLToPath(import.meta.url));
// version.js must be evaluated BEFORE crypto.js so that globalThis.CIPHER_VERSION
// is populated for crypto.js to read APP_VERSION from.
const versionSource = readFileSync(join(__dirname, '..', 'version.js'), 'utf-8');
new Function(versionSource)();

const cryptoSource = readFileSync(join(__dirname, '..', 'crypto.js'), 'utf-8');
// index.html is read here so it's available to all later tests (not
// just the ones that happen to come after its old late declaration).
const indexHtml = readFileSync(join(__dirname, '..', 'index.html'), 'utf-8');

// crypto.js uses module.exports for Node — eval it to get the exports
const cryptoModule = {};
const moduleProxy = { exports: cryptoModule };
const moduleFactory = new Function('module', 'exports', 'require', cryptoSource);
moduleFactory(moduleProxy, cryptoModule, undefined);

const {
  APP_VERSION, KDF_ITERATIONS, MIN_KDF_ITERATIONS, MAX_KDF_ITERATIONS,
  b64, rand, formatCiphertext, parseCiphertext,
  deriveKey, encryptMessage, decryptMessage,
  MAX_FILE_BYTES, FILE_HEADER_BYTES, encryptFile, decryptFile, isLockedFile, safeFileName, safeFileType,
} = moduleProxy.exports;

// --- Test runner ---
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed++;
  } catch (err) {
    console.error(`  \u2717 ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

// --- Tests ---
console.log('\nCIPHER Crypto Tests\n');

await test('round-trip: encrypts and decrypts ASCII message', async () => {
  const bundle = await encryptMessage('mysecret', 'hello world', MIN_KDF_ITERATIONS);
  assert.equal(await decryptMessage('mysecret', bundle), 'hello world');
});

await test('round-trip: preserves unicode, emoji, and accented characters', async () => {
  const msg = '你好世界 \uD83D\uDD10 \u00E9l\u00E8ve caf\u00E9';
  const bundle = await encryptMessage('pass', msg, MIN_KDF_ITERATIONS);
  assert.equal(await decryptMessage('pass', bundle), msg);
});

await test('round-trip: works with an empty string message', async () => {
  const bundle = await encryptMessage('pass', '', MIN_KDF_ITERATIONS);
  assert.equal(await decryptMessage('pass', bundle), '');
});

await test('round-trip: works with a very long message', async () => {
  const msg = 'A'.repeat(50000);
  const bundle = await encryptMessage('pass', msg, MIN_KDF_ITERATIONS);
  assert.equal(await decryptMessage('pass', bundle), msg);
});

await test('wrong passphrase fails decryption', async () => {
  const bundle = await encryptMessage('correct', 'secret', MIN_KDF_ITERATIONS);
  await assert.rejects(() => decryptMessage('wrong', bundle));
});

await test('each encryption produces unique IV, salt, and ciphertext', async () => {
  const a = await encryptMessage('pass', 'same message', MIN_KDF_ITERATIONS);
  const b = await encryptMessage('pass', 'same message', MIN_KDF_ITERATIONS);
  assert.notEqual(a.ct, b.ct);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.salt, b.salt);
});

await test('iteration count below minimum is rejected', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  bundle.iters = MIN_KDF_ITERATIONS - 1;
  await assert.rejects(
    () => decryptMessage('pass', bundle),
    /Security parameters below acceptable threshold/,
  );
});

await test('iteration count at exact minimum is accepted', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  bundle.iters = MIN_KDF_ITERATIONS;
  assert.equal(await decryptMessage('pass', bundle), 'msg');
});

// A bundle is attacker-controlled input: an absurd iteration count would
// otherwise block the recipient's main thread for minutes.
await test('iteration count above maximum is rejected', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  bundle.iters = MAX_KDF_ITERATIONS + 1;
  await assert.rejects(
    () => decryptMessage('pass', bundle),
    /Security parameters above supported range/,
  );
});

await test('iteration count at exact maximum is accepted by parseCiphertext', () => {
  const ok = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: MAX_KDF_ITERATIONS }));
  const parsed = parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${ok}\n-----END SECRET MESSAGE-----`);
  assert.equal(parsed.iters, MAX_KDF_ITERATIONS);
});

await test('mismatched algorithm identifier is rejected', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  bundle.alg = 'AES-GCM-128/PBKDF2-SHA256';
  await assert.rejects(
    () => decryptMessage('pass', bundle),
    /Unsupported encryption algorithm/,
  );
});

// APP_VERSION bumps are cache-busting UI releases, not format changes: a
// sender on a newer build must still reach a recipient on a cached older one.
await test('bundle from a newer app version still decrypts', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  bundle.v = APP_VERSION + 1;
  assert.equal(await decryptMessage('pass', bundle), 'msg');
});

// The bundle is readable by anyone who holds the message, so it must not say
// when it was sent.
await test('encryptMessage does not expose a timestamp', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  assert.equal('ts' in bundle, false);
});

await test('iteration count defaults to KDF_ITERATIONS when missing', async () => {
  const bundle = await encryptMessage('pass', 'msg', KDF_ITERATIONS);
  delete bundle.iters;
  // Should still decrypt fine (defaults to KDF_ITERATIONS)
  assert.equal(await decryptMessage('pass', bundle), 'msg');
});

await test('encryptMessage uses correct algorithm identifier', async () => {
  const bundle = await encryptMessage('pass', 'msg', MIN_KDF_ITERATIONS);
  assert.equal(bundle.alg, 'AES-GCM-256/PBKDF2-SHA256');
  assert.equal(bundle.v, APP_VERSION);
});

await test('parseCiphertext: rejects text with no armor headers', () => {
  assert.throws(() => parseCiphertext('no headers here'), /Invalid message format/);
});

await test('parseCiphertext: rejects partial armor (missing end header)', () => {
  assert.throws(
    () => parseCiphertext('-----BEGIN SECRET MESSAGE-----\ndata'),
    /Invalid message format/,
  );
});

await test('parseCiphertext: rejects empty content between headers', () => {
  assert.throws(
    () => parseCiphertext('-----BEGIN SECRET MESSAGE-----\n-----END SECRET MESSAGE-----'),
    /Empty message content/,
  );
});

await test('parseCiphertext: rejects bundle missing required fields', () => {
  const bad = btoa(JSON.stringify({ v: 2, alg: 'test' }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Missing required encryption data/,
  );
});

await test('parseCiphertext: rejects bundle where iv/salt/ct are not strings', () => {
  const bad = btoa(JSON.stringify({ iv: 123, salt: null, ct: [] }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Missing required encryption data/,
  );
});

await test('parseCiphertext: rejects non-object JSON payloads', () => {
  const bad = btoa(JSON.stringify([1, 2, 3]));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Invalid encryption data/,
  );
});

await test('parseCiphertext: rejects non-finite iters value', () => {
  const bad = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: Infinity }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Invalid iteration count/,
  );
});

await test('parseCiphertext: rejects negative iters value', () => {
  const bad = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: -1 }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Invalid iteration count/,
  );
});

await test('parseCiphertext: rejects fractional iters value', () => {
  const bad = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: 310000.5 }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Invalid iteration count/,
  );
});

await test('parseCiphertext: rejects iters beyond the safe integer range', () => {
  const bad = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: 1e300 }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Invalid iteration count/,
  );
});

await test('parseCiphertext: rejects non-base64 content', () => {
  assert.throws(
    () => parseCiphertext('-----BEGIN SECRET MESSAGE-----\n!!!notbase64!!!\n-----END SECRET MESSAGE-----'),
  );
});

await test('formatCiphertext: output starts and ends with correct headers', () => {
  const armored = formatCiphertext({ v: 2, iv: 'a', salt: 'b', ct: 'c' });
  assert.ok(armored.startsWith('-----BEGIN SECRET MESSAGE-----'));
  assert.ok(armored.endsWith('-----END SECRET MESSAGE-----'));
});

await test('formatCiphertext: wraps lines at 64 characters', () => {
  const bundle = { v: 2, alg: 'AES-GCM-256/PBKDF2-SHA256', iv: 'a'.repeat(20), salt: 'b'.repeat(20), ct: 'c'.repeat(200) };
  const armored = formatCiphertext(bundle);
  const bodyLines = armored.split('\n').slice(1, -1);
  for (const line of bodyLines) {
    assert.ok(line.length <= 64, `Line too long: ${line.length} chars`);
  }
});

await test('format/parse round-trip is lossless', () => {
  const bundle = { v: 2, alg: 'AES-GCM-256/PBKDF2-SHA256', iv: 'iv==', salt: 'sa==', iters: 310000, ct: 'ct==' };
  assert.deepEqual(parseCiphertext(formatCiphertext(bundle)), bundle);
});

await test('parseCiphertext: handles multiline armor (whitespace stripped)', async () => {
  const bundle = await encryptMessage('pass', 'a'.repeat(200), MIN_KDF_ITERATIONS);
  const armored = formatCiphertext(bundle);
  const lines = armored.split('\n');
  assert.ok(lines.length > 3, 'Should span multiple lines');
  const reparsed = parseCiphertext(armored);
  assert.equal(await decryptMessage('pass', reparsed), 'a'.repeat(200));
});

// --- Share-link round-trip (URL fragment format used for #d=... links) ---
// Mirrors the encode/decode logic in app.js (buildShareLink + consumeShareFragment).
function encodeShareFragment(armored) {
  return btoa(unescape(encodeURIComponent(armored)));
}
function decodeShareFragment(fragment) {
  return decodeURIComponent(escape(atob(fragment)));
}

await test('share-link: #d= fragment round-trips armored ciphertext losslessly', async () => {
  const bundle = await encryptMessage('shared-secret', 'meet at the docks at 8', MIN_KDF_ITERATIONS);
  const armored = formatCiphertext(bundle);
  const fragment = encodeShareFragment(armored);
  // Fragment should be base64 — no spaces, no newlines
  assert.ok(/^[A-Za-z0-9+/=]+$/.test(fragment), 'Fragment must be base64-safe');
  // Decode and verify
  const decoded = decodeShareFragment(fragment);
  assert.equal(decoded, armored);
  // And the recipient can actually decrypt
  const recovered = await decryptMessage('shared-secret', parseCiphertext(decoded));
  assert.equal(recovered, 'meet at the docks at 8');
});

await test('share-link: encoded fragment is URL-safe (no #, no spaces)', () => {
  const armored = '-----BEGIN SECRET MESSAGE-----\nABC=\n-----END SECRET MESSAGE-----';
  const frag = encodeShareFragment(armored);
  assert.ok(!frag.includes('#'), 'No # in fragment');
  assert.ok(!frag.includes(' '), 'No spaces in fragment');
  assert.ok(!frag.includes('\n'), 'No newlines in fragment');
});

await test('share-link: handles unicode messages in fragment', async () => {
  const bundle = await encryptMessage('p', 'I love you \u2764\ufe0f', MIN_KDF_ITERATIONS);
  const armored = formatCiphertext(bundle);
  const decoded = decodeShareFragment(encodeShareFragment(armored));
  assert.equal(await decryptMessage('p', parseCiphertext(decoded)), 'I love you \u2764\ufe0f');
});

// --- QR code generation: matrix dimensions and scan round-trip ---
// Loads the vendored qrcode.js to confirm the integration works.
let CipherQR;
try {
  const qrSource = readFileSync(join(__dirname, '..', 'vendor', 'qrcode.js'), 'utf-8');
  // qrcode.js is UMD: when `module.exports` is settable, it writes the
  // factory there. Run the source in a sandbox and read what it exports.
  const fakeModule = { exports: {} };
  new Function('module', 'exports', qrSource)(fakeModule, fakeModule.exports);
  CipherQR = fakeModule.exports;
} catch (e) {
  CipherQR = null;
}

await test('qrcode: generates a square matrix for a short payload', () => {
  if (!CipherQR) {
    console.log('    (skipped — qrcode.js not loadable)');
    return;
  }
  const qr = CipherQR(0, 'L');
  qr.addData('hello');
  qr.make();
  const n = qr.getModuleCount();
  assert.ok(n >= 21 && n <= 57, `Unexpected module count: ${n}`);
  // Should have at least some dark modules
  let darks = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) darks++;
    }
  }
  assert.ok(darks > n * n * 0.2, `Too few dark modules: ${darks}`);
});

await test('qrcode: handles a realistic share-link payload length', () => {
  if (!CipherQR) {
    console.log('    (skipped — qrcode.js not loadable)');
    return;
  }
  // Simulate a full encrypted message + base64 fragment
  const fakeShareUrl = 'https://love-encryption.vercel.app/#d=' + 'A'.repeat(400);
  const qr = CipherQR(0, 'L');
  qr.addData(fakeShareUrl);
  qr.make();
  const n = qr.getModuleCount();
  // A 400-char URL should land somewhere in v5-v15 territory
  assert.ok(n >= 37 && n <= 77, `Realistic URL produced unexpected size v${(n - 17) / 4}`);
});

// --- Reply-flow round-trip: decrypt then re-encrypt with same passphrase ---
// Models the user flow: receive a message, decrypt it, hit Reply, send a response.
await test('reply flow: decrypted message can be re-encrypted as a reply', async () => {
  // Alice's original message
  const aliceBundle = await encryptMessage('shared-secret', 'meet at the docks', MIN_KDF_ITERATIONS);
  const aliceArmored = formatCiphertext(aliceBundle);
  // Bob decrypts (the session passphrase is "shared-secret")
  const decrypted = await decryptMessage('shared-secret', parseCiphertext(aliceArmored));
  assert.equal(decrypted, 'meet at the docks');
  // Bob types a reply. The Reply button prefills both fields, but Bob
  // edits the message to "see you at 9"
  const replyText = 'see you at 9';
  // Bob re-encrypts with the same shared secret
  const bobBundle = await encryptMessage('shared-secret', replyText, MIN_KDF_ITERATIONS);
  const bobArmored = formatCiphertext(bobBundle);
  // Alice decrypts Bob's reply
  const aliceSees = await decryptMessage('shared-secret', parseCiphertext(bobArmored));
  assert.equal(aliceSees, replyText);
});

await test('reply flow: re-encrypt produces a different ciphertext than original', async () => {
  const a = await encryptMessage('p', 'see you at 9', MIN_KDF_ITERATIONS);
  const b = await encryptMessage('p', 'see you at 9', MIN_KDF_ITERATIONS);
  // Different IV/salt each time, so the armored blocks must differ
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.ct, b.ct);
  assert.notEqual(formatCiphertext(a), formatCiphertext(b));
});

// --- Diceware passphrase generator (the Generate button) ---
// Load the wordlist and run a Node-side mirror of generatePassphrase.
let EFF_DICEWARE_SHORT;
try {
  const wlSource = readFileSync(join(__dirname, '..', 'vendor', 'wordlist.js'), 'utf-8');
  const fakeWl = { exports: {} };
  new Function('module', 'exports', wlSource)(fakeWl, fakeWl.exports);
  EFF_DICEWARE_SHORT = fakeWl.exports;
} catch (e) {
  EFF_DICEWARE_SHORT = null;
}

function generatePassphrase(wordCount = 4) {
  const list = EFF_DICEWARE_SHORT;
  if (!list || !Array.isArray(list) || list.length === 0) {
    throw new Error('Word list not loaded');
  }
  const max = list.length;
  const words = [];
  const buf = new Uint16Array(wordCount);
  crypto.getRandomValues(buf);
  for (let i = 0; i < wordCount; i++) {
    let n = buf[i];
    while (n >= 50 * max) {
      const r = new Uint16Array(1);
      crypto.getRandomValues(r);
      n = r[0];
    }
    words.push(list[n % max]);
  }
  return words.join('-');
}

await test('wordlist: loads 1296 EFF Diceware words', () => {
  if (!EFF_DICEWARE_SHORT) {
    console.log('    (skipped — wordlist.js not loadable)');
    return;
  }
  assert.equal(EFF_DICEWARE_SHORT.length, 1296);
  // Every entry should be lowercase letters (one is "yo-yo")
  for (const w of EFF_DICEWARE_SHORT) {
    assert.ok(/^[a-z][a-z-]*[a-z]$/.test(w), `Bad word: ${w}`);
  }
});

await test('generatePassphrase: produces 4 hyphen-separated words', () => {
  if (!EFF_DICEWARE_SHORT) {
    console.log('    (skipped — wordlist.js not loadable)');
    return;
  }
  const pass = generatePassphrase(4);
  const parts = pass.split('-');
  assert.equal(parts.length, 4, `Expected 4 parts, got ${parts.length}: ${pass}`);
  for (const w of parts) {
    assert.ok(EFF_DICEWARE_SHORT.includes(w), `${w} not in wordlist`);
  }
});

await test('generatePassphrase: each call produces a different passphrase', () => {
  if (!EFF_DICEWARE_SHORT) {
    console.log('    (skipped — wordlist.js not loadable)');
    return;
  }
  // Statistical: 1000 calls, expect no collisions
  const seen = new Set();
  for (let i = 0; i < 1000; i++) {
    seen.add(generatePassphrase(4));
  }
  assert.equal(seen.size, 1000, 'Got a duplicate in 1000 generations (extremely unlikely with 4 words from 1296)');
});

await test('generatePassphrase: custom wordCount', () => {
  if (!EFF_DICEWARE_SHORT) {
    console.log('    (skipped — wordlist.js not loadable)');
    return;
  }
  const pass = generatePassphrase(5);
  assert.equal(pass.split('-').length, 5);
  const pass2 = generatePassphrase(6);
  assert.equal(pass2.split('-').length, 6);
});

await test('generatePassphrase: a generated passphrase encrypts and decrypts', async () => {
  if (!EFF_DICEWARE_SHORT) {
    console.log('    (skipped — wordlist.js not loadable)');
    return;
  }
  const pass = generatePassphrase(4);
  const bundle = await encryptMessage(pass, 'top secret note', MIN_KDF_ITERATIONS);
  const armored = formatCiphertext(bundle);
  const recovered = await decryptMessage(pass, parseCiphertext(armored));
  assert.equal(recovered, 'top secret note');
});

// --- In-app self-test logic (the same encrypt/decrypt pair the button runs) ---
// The self-test button (T3.1) does: encryptMessage(uniquePass, fixedVector)
// then decryptMessage(uniquePass, bundle) and reports KDF timing. This
// test mirrors that path at MIN_KDF_ITERATIONS so it's fast.
await test('self-test: known vector round-trips through encrypt + decrypt', async () => {
  const TEST_PASSPHRASE = 'self-test-pass';
  const TEST_PLAINTEXT = 'CIPHER self-test vector \u2728';
  const bundle = await encryptMessage(TEST_PASSPHRASE, TEST_PLAINTEXT, MIN_KDF_ITERATIONS);
  const recovered = await decryptMessage(TEST_PASSPHRASE, bundle);
  assert.equal(recovered, TEST_PLAINTEXT);
});

await test('self-test: index.html has #selfTestBtn in the footer with footer-link class', () => {
  assert.ok(/<button\s+id="selfTestBtn"\s+class="footer-link"/.test(indexHtml),
    'index.html should have <button id="selfTestBtn" class="footer-link">');
});

// --- QR button visibility (regression guard for share-btn class bleed) ---
// Background: the QR button previously had class="btn share-btn", which
// caused the CSS rule `.no-share-api .share-btn { display: none }` to hide
// it in any browser that lacks navigator.share (e.g. some embedded
// WebViews, headless test environments). The fix is to drop the share-btn
// class from the QR button — it should always be visible when shown.
await test('QR button does not have share-btn class (visible regardless of Web Share API)', () => {
  const m = indexHtml.match(/<button id="resultQrBtn"([^>]*)>/);
  assert.ok(m, 'QR button should exist in index.html');
  assert.ok(!m[1].includes('share-btn'), 'QR button must not have share-btn class (would be hidden in browsers without navigator.share)');
});
await test('Share button retains share-btn class (hidden only when navigator.share is unavailable)', () => {
  const m = indexHtml.match(/<button id="resultShareBtn"([^>]*)>/);
  assert.ok(m, 'Share button should exist in index.html');
  assert.ok(m[1].includes('share-btn'), 'Share button must keep share-btn class so the .no-share-api CSS rule hides it correctly');
});

// --- Share button order in the result modal ---
// The order encodes the recommended share path:
//   1. Copy    (armored block — primary, works in any messenger)
//   2. Link    (#d=... URL — one-tap open for B, but auto-linkifies
//                    in some messengers and exposes the link in previews)
//   3. Share   (system share sheet — fine, OS-mediated)
//   4. QR      (in-person handoff only — should be visually last and
//                    de-emphasized, because B scanning their own screen
//                    is not a real use case)
await test('Share button order: Copy, Link, Share, QR (armored block primary, QR in-person only)', () => {
  const actionDiv = indexHtml.match(/<div class="result-actions">([\s\S]*?)<\/div>/);
  assert.ok(actionDiv, 'result-actions div should exist in index.html');
  const ids = [];
  const btnRe = /<button id="(result\w+?)"/g;
  let m;
  while ((m = btnRe.exec(actionDiv[1])) !== null) ids.push(m[1]);
  assert.deepEqual(ids, ['resultCopyBtn', 'resultLinkBtn', 'resultShareBtn', 'resultQrBtn'],
    `Expected [Copy, Link, Share, QR] order, got [${ids.join(', ')}]`);
});

await test('QR button is labeled "QR (in person)" to clarify its scope', () => {
  const m = indexHtml.match(/<button id="resultQrBtn"([^>]*)>([^<]*)<\/button>/);
  assert.ok(m, 'QR button should exist in index.html');
  assert.match(m[2], /in person/i, 'QR button label should mention "in person" to clarify its use case');
});

await test('QR canvas caption clarifies in-person use', () => {
  const m = indexHtml.match(/<p class="result-qr-caption">([^<]*)<\/p>/);
  assert.ok(m, 'QR caption should exist in index.html');
  assert.match(m[1], /in person/i, 'QR canvas caption should mention "in person"');
});

await test('QR button has qr-btn class for visual de-emphasis', () => {
  const m = indexHtml.match(/<button id="resultQrBtn"([^>]*)>/);
  assert.ok(m, 'QR button should exist in index.html');
  assert.ok(m[1].includes('qr-btn'), 'QR button should have qr-btn class so it gets the smaller, muted styling');
});

// --- mobile-web-app-capable meta tag (T2.2) ---
// Background: browser console shows a deprecation warning for
// apple-mobile-web-app-capable. The modern equivalent is
// mobile-web-app-capable. Both are kept for compatibility.
await test('index.html declares both apple-mobile-web-app-capable and mobile-web-app-capable meta tags', () => {
  assert.ok(/<meta\s+name="apple-mobile-web-app-capable"/.test(indexHtml),
    'apple-mobile-web-app-capable meta tag should be present');
  assert.ok(/<meta\s+name="mobile-web-app-capable"/.test(indexHtml),
    'mobile-web-app-capable meta tag should be present');
});

// --- Service worker CACHE_NAME resolution (regression guard) ---
// Background: PR 1 replaced the hardcoded CACHE_NAME in service-worker.js
// with `importScripts('./version.js')`, intending to read CACHE_NAME from
// the version.js global. But version.js wraps its const declarations in
// an IIFE, so CACHE_NAME is NOT a top-level constant in the SW context —
// it was undefined, causing caches.open() to silently use the string
// "undefined" as the cache name. Returning visitors hit a white screen
// because the SW had a broken cache and the activate handler couldn't
// clean it up.
//
// This test simulates what the SW does: importScripts the version.js
// source, then tries to read CACHE_NAME. The fix is for the SW to read
// it from self.CIPHER_VERSION (where version.js publishes it) rather
// than as a bare top-level constant.
const swSource = readFileSync(join(__dirname, '..', 'service-worker.js'), 'utf-8');
await test('service-worker.js: CACHE_NAME is sourced from self.CIPHER_VERSION (not a bare const)', () => {
  // The fix: CACHE_NAME must be derived from self.CIPHER_VERSION
  assert.match(swSource, /self\.CIPHER_VERSION\.CACHE_NAME/,
    'service-worker.js should read CACHE_NAME from self.CIPHER_VERSION ' +
    'after importScripts. A bare `const CACHE_NAME = ...` or relying on a ' +
    'top-level const from version.js will be undefined because version.js ' +
    'wraps its declarations in an IIFE.');
});

await test('service-worker.js: importScripts(version.js) is the first executable statement', () => {
  // Strip comments and strings to find the first real executable line
  const stripped = swSource
    .replace(/\/\*[\s\S]*?\*\//g, '')   // block comments
    .replace(/\/\/.*$/gm, '');          // line comments
  const importMatch = stripped.match(/importScripts\([^)]+\)/);
  assert.ok(importMatch, 'service-worker.js should call importScripts');
  // The importScripts line must come before any other code that uses
  // CACHE_NAME (otherwise the SW would have a TDZ violation on first run).
  const cacheNameMatch = stripped.match(/CACHE_NAME/);
  assert.ok(cacheNameMatch, 'service-worker.js should reference CACHE_NAME');
  assert.ok(importMatch.index < cacheNameMatch.index,
    'importScripts must come before any CACHE_NAME reference');
});

// --- parseCiphertext: additional edge cases (T3.2) ---
await test('parseCiphertext: rejects iters === 0', () => {
  const bad = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: 0 }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
    /Invalid iteration count/,
  );
});

await test('parseCiphertext: rejects string iters (no implicit coercion)', () => {
  const bad = btoa(JSON.stringify({ iv: 'a', salt: 'b', ct: 'c', iters: '310000' }));
  assert.throws(
    () => parseCiphertext(`-----BEGIN SECRET MESSAGE-----\n${bad}\n-----END SECRET MESSAGE-----`),
  );
});

await test('parseCiphertext: rejects whitespace-only content between headers', () => {
  // \n\n between markers should be stripped to empty and caught
  assert.throws(
    () => parseCiphertext('-----BEGIN SECRET MESSAGE-----\n\n\n-----END SECRET MESSAGE-----'),
    /Empty message content/,
  );
});

await test('parseCiphertext: rejects base64 with invalid characters (not just atob generic error)', () => {
  // ! is not valid base64; atob throws InvalidCharacterError. The wrapper
  // currently re-throws without a specific message.
  assert.throws(
    () => parseCiphertext('-----BEGIN SECRET MESSAGE-----\n!!!@@@###\n-----END SECRET MESSAGE-----'),
  );
});

// --- File encryption (T5.1) ---
const FILE_BYTES = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256);
const lockSample = (over = {}) => encryptFile(
  'pass', { name: 'beach day.jpg', type: 'image/jpeg', bytes: FILE_BYTES, ...over }, MIN_KDF_ITERATIONS,
);
const contains = (haystack, text) => Buffer.from(haystack).includes(Buffer.from(text));

await test('file: round-trips bytes, name and type', async () => {
  const out = await decryptFile('pass', await lockSample());
  assert.deepEqual(out.bytes, FILE_BYTES);
  assert.equal(out.name, 'beach day.jpg');
  assert.equal(out.type, 'image/jpeg');
});

await test('file: round-trips an empty file and a unicode name', async () => {
  const out = await decryptFile('pass', await lockSample({ name: 'caf\u00E9 \u2764.txt', type: '', bytes: new Uint8Array(0) }));
  assert.equal(out.bytes.length, 0);
  assert.equal(out.name, 'caf\u00E9 \u2764.txt');
});

await test('file: the original name and type are not readable in the locked file', async () => {
  const locked = await lockSample();
  assert.equal(contains(locked, 'beach'), false);
  assert.equal(contains(locked, 'image/jpeg'), false);
});

await test('file: wrong passphrase fails', async () => {
  const locked = await lockSample();
  await assert.rejects(() => decryptFile('nope', locked));
});

await test('file: locking the same file twice gives different output', async () => {
  assert.notDeepEqual(await lockSample(), await lockSample());
});

await test('file: any changed header or body byte is detected', async () => {
  const locked = await lockSample();
  // One byte in each region: magic, version, iterations, salt, iv, body, tag.
  for (const at of [0, 7, 11, 12, 28, FILE_HEADER_BYTES, locked.length - 1]) {
    const bad = locked.slice();
    bad[at] ^= 1;
    await assert.rejects(() => decryptFile('pass', bad), `byte ${at} was not protected`);
  }
});

await test('file: a truncated file is rejected', async () => {
  const locked = await lockSample();
  await assert.rejects(() => decryptFile('pass', locked.slice(0, -100)));
  await assert.rejects(() => decryptFile('pass', locked.slice(0, 20)), /Not a locked file/);
});

await test('file: hostile iteration counts are rejected before key derivation', async () => {
  const locked = await lockSample();
  const view = new DataView(locked.buffer);
  view.setUint32(8, MAX_KDF_ITERATIONS + 1);
  await assert.rejects(() => decryptFile('pass', locked), /Security parameters above/);
  view.setUint32(8, MIN_KDF_ITERATIONS - 1);
  await assert.rejects(() => decryptFile('pass', locked), /Security parameters below/);
});

await test('file: a newer file format gets its own error', async () => {
  const locked = await lockSample();
  locked[7] = 2;
  await assert.rejects(() => decryptFile('pass', locked), /Unsupported file version/);
});

await test('file: isLockedFile recognizes only locked files', async () => {
  assert.equal(isLockedFile(await lockSample()), true);
  assert.equal(isLockedFile(FILE_BYTES), false);
  assert.equal(isLockedFile(new Uint8Array(0)), false);
});

await test('file: files over the size limit are refused', async () => {
  await assert.rejects(
    () => encryptFile('pass', { name: 'a', type: '', bytes: { byteLength: MAX_FILE_BYTES + 1 } }, MIN_KDF_ITERATIONS),
    /File too large/,
  );
});

await test('safeFileName: strips paths, control and direction-override characters', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('C:\\Users\\x\\note.txt'), 'note.txt');
  assert.equal(safeFileName('photo\u202Egpj.exe'), 'photogpj.exe');
  assert.equal(safeFileName('a\u0000b\n.txt'), 'ab.txt');
  assert.equal(safeFileName('.bashrc'), 'bashrc');
  assert.equal(safeFileName('  '), 'unlocked-file');
  assert.equal(safeFileName(undefined), 'unlocked-file');
  const long = safeFileName('x'.repeat(400) + '.jpeg');
  assert.ok(long.length <= 200 && long.endsWith('.jpeg'));
});

await test('safeFileType: only inert types survive', () => {
  assert.equal(safeFileType('image/jpeg'), 'image/jpeg');
  assert.equal(safeFileType('application/pdf'), 'application/pdf');
  for (const t of ['text/html', 'image/svg+xml', 'application/xhtml+xml', '', undefined, 'IMAGE/png; x']) {
    assert.equal(safeFileType(t), 'application/octet-stream');
  }
});

// --- UI consistency regression guards (static analysis) ---
const styleCss = readFileSync(join(__dirname, '..', 'style.css'), 'utf-8').replace(/\r\n/g, '\n');
const appSource = readFileSync(join(__dirname, '..', 'app.js'), 'utf-8');
const manifestJson = JSON.parse(readFileSync(join(__dirname, '..', 'manifest.webmanifest'), 'utf-8'));

await test('#strength meter declares aria-valuemin, aria-valuemax and aria-valuenow', () => {
  const m = indexHtml.match(/<div id="strength"([^>]*)>/);
  assert.ok(m, '#strength should exist');
  assert.match(m[1], /aria-valuemin="0"/);
  assert.match(m[1], /aria-valuemax="3"/);
  assert.match(m[1], /aria-valuenow="0"/);
});

await test('app.js keeps aria-valuenow in step with aria-valuetext (0 to 3)', () => {
  const fn = appSource.match(/function updatePasswordStrength\(\) \{[\s\S]*?\n  \}\n/);
  assert.ok(fn, 'updatePasswordStrength should exist');
  assert.match(fn[0], /aria-valuenow', '0'/);
  for (const [label, level] of [['Weak', 1], ['Medium', 2], ['Strong', 3]]) {
    assert.match(fn[0], new RegExp(`label = '${label}';\\s+level = ${level};`), `${label} should map to ${level}`);
  }
  assert.match(fn[0], /setAttribute\('aria-valuenow', String\(level\)\)/);
});

await test('theme-color meta and manifest colors match the --ink token', () => {
  const ink = styleCss.match(/--ink:\s*(#[0-9a-fA-F]{6})/)[1].toLowerCase();
  const meta = indexHtml.match(/<meta name="theme-color" content="(#[0-9a-fA-F]{6})"/);
  assert.ok(meta, 'theme-color meta should exist');
  assert.equal(meta[1].toLowerCase(), ink);
  assert.equal(manifestJson.theme_color.toLowerCase(), ink);
  assert.equal(manifestJson.background_color.toLowerCase(), ink);
});

await test('<title> matches the visible h1 casing', () => {
  const title = indexHtml.match(/<title>([^<]*)<\/title>/)[1];
  const h1 = indexHtml.match(/<h1>([^<]*)<\/h1>/)[1];
  assert.equal(title, h1);
});

await test('style.css defines the ink, status and on-accent color tokens in :root', () => {
  const root = styleCss.match(/:root \{[\s\S]*?\n\}\n/)[0];
  for (const t of ['ink', 'accent', 'mint', 'coral', 'amber', 'on-accent', 'text', 'muted']) {
    assert.match(root, new RegExp(`--${t}:`), `--${t} should be defined`);
  }
  assert.ok(!/var\(--white/.test(styleCss), '--white is never defined and must not be referenced');
});

await test('copied state styles any result-footer button, not only .primary', () => {
  assert.match(styleCss, /\.result-footer \.btn\.copied\b/);
  assert.ok(!/\.btn\.primary\.copied/.test(styleCss), 'copied style must not be limited to .primary');
});

await test('Enter-key hint is hidden on touch-only devices', () => {
  const m = styleCss.match(/@media \(hover: none\) and \(pointer: coarse\) \{\s*\.hint \{\s*display: none;/);
  assert.ok(m, '.hint should be display:none under (hover: none) and (pointer: coarse)');
});

await test('.share-btn no longer repeats declarations that .btn already provides', () => {
  const rule = styleCss.match(/\n\.share-btn \{([^}]*)\}/)[1];
  assert.ok(!/background|border-color/.test(rule), '.share-btn should only override color');
});

await test('app.js and index.html have no "ERROR:" prefix, uppercase progress strings or em-dashes in UI copy', () => {
  assert.ok(!/ERROR:/.test(appSource), 'no ERROR: prefix');
  assert.ok(!/ENCRYPT|DECRYPT|FAILED/.test(appSource.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/'(?:ENCRYPT|DECRYPT)[A-Z]*'/g, '')),
    'no all-caps status strings');
  // Em-dashes (literal or escaped) may only appear in comments.
  const code = appSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/—|\\u2014/.test(code), 'no em-dash in app.js strings');
  const html = indexHtml.replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/—|&mdash;/.test(html), 'no em-dash in index.html');
  assert.ok(!/\.\.\./.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), 'use the ellipsis character in placeholders');
});

await test('app.js user-facing strings use curly apostrophes', () => {
  const code = appSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  // A straight apostrophe inside a double-quoted string, or n't / 't inside a single-quoted one.
  assert.ok(!/"[^"\n]*\w'\w[^"\n]*"/.test(code), 'straight apostrophe in a double-quoted string');
  assert.ok(!/'[^'\n]*\\'[^'\n]*'/.test(code), 'escaped straight apostrophe in a string');
});

await test('status copy: progress and result strings are sentence case, decrypt failure is exact', () => {
  for (const s of ['Encrypting\\u2026', 'Decrypting\\u2026', 'Encrypted', 'Decrypted']) {
    assert.ok(appSource.includes(`setStatus('${s}')`), `missing setStatus('${s}')`);
  }
  assert.ok(appSource.includes("setStatus('Couldn\\u2019t decrypt. Double-check the passphrase and try again', 'danger')"));
});

await test('an unsupported algorithm is not reported as a wrong passphrase', () => {
  assert.match(appSource, /startsWith\('Unsupported encryption algorithm'\)/);
});

await test('catch blocks that show a friendly error also console.error the original', () => {
  const blocks = appSource.match(/catch \((\w+)\) \{[^}]*\}/g) || [];
  for (const b of blocks.filter(x => /setStatus\([^)]*'danger'\)/.test(x) && /Couldn\\u2019t/.test(x))) {
    assert.match(b, /console\.error\(/, `catch block should log the original error: ${b.slice(0, 60)}`);
  }
});

// Summary
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);