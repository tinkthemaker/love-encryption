/**
 * CIPHER — Shared Crypto Module
 * Core cryptographic primitives used by both app.js and the test suite.
 * Any change to encryption parameters or algorithms MUST be made here
 * so that tests and the app stay in sync.
 *
 * Wrapped in an IIFE so internal `const` bindings (APP_VERSION,
 * KDF_ITERATIONS, etc.) don't leak into the script's shared global
 * lexical environment, where they would collide with other
 * <script>-loaded files like version.js.
 */
(() => {

// APP_VERSION is sourced from version.js (loaded before this file in
// index.html and in the test runner). The fallback guards against
// version.js failing to load — the bundled `v` field is for future
// compatibility and not used by decrypt, so a stale value is harmless.
const APP_VERSION =
  (typeof globalThis !== 'undefined' && globalThis.CIPHER_VERSION && globalThis.CIPHER_VERSION.APP_VERSION) || 1;
const KDF_ITERATIONS = 310000;
const MIN_KDF_ITERATIONS = 100000;
// Ceiling on the iteration count a received message may request. Without
// it, a hostile bundle claiming billions of iterations blocks the main
// thread for minutes with no way to cancel.
const MAX_KDF_ITERATIONS = 5000000;
const DEBOUNCE_DELAY = 150;
const ALG_ID = 'AES-GCM-256/PBKDF2-SHA256';

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Safe Base64 encoding/decoding that handles large buffers.
 * Avoids stack overflow from spread operator on large arrays.
 */
const b64 = {
  to: buf => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  },
  from: str => Uint8Array.from(atob(str), c => c.charCodeAt(0)).buffer,
};

const rand = n => crypto.getRandomValues(new Uint8Array(n));

/**
 * Formats an encrypted bundle into an armored text block.
 * @param {object} bundle The encrypted data object.
 * @returns {string} The formatted ciphertext string.
 */
function formatCiphertext(bundle) {
  const jsonString = JSON.stringify(bundle);
  const base64String = btoa(jsonString);
  const lines = base64String.match(/.{1,64}/g) || [];
  return `-----BEGIN SECRET MESSAGE-----\n${lines.join('\n')}\n-----END SECRET MESSAGE-----`;
}

/**
 * Parses an armored text block back into an object.
 * @param {string} armoredText The formatted ciphertext.
 * @returns {object} The parsed encrypted data object.
 * @throws {Error} If the ciphertext format is invalid.
 */
function parseCiphertext(armoredText) {
  const trimmed = armoredText.trim();
  if (!trimmed.includes('-----BEGIN SECRET MESSAGE-----') ||
      !trimmed.includes('-----END SECRET MESSAGE-----')) {
    throw new Error('Invalid message format');
  }
  const base64String = trimmed
    .replace('-----BEGIN SECRET MESSAGE-----', '')
    .replace('-----END SECRET MESSAGE-----', '')
    .replace(/\s/g, '');
  if (!base64String) {
    throw new Error('Empty message content');
  }
  const jsonString = atob(base64String);
  const bundle = JSON.parse(jsonString);
  if (typeof bundle !== 'object' || bundle === null || Array.isArray(bundle)) {
    throw new Error('Invalid encryption data');
  }
  if (typeof bundle.iv !== 'string' || !bundle.iv ||
      typeof bundle.salt !== 'string' || !bundle.salt ||
      typeof bundle.ct !== 'string' || !bundle.ct) {
    throw new Error('Missing required encryption data');
  }
  if (bundle.iters !== undefined && (!Number.isSafeInteger(bundle.iters) || bundle.iters <= 0)) {
    throw new Error('Invalid iteration count in message');
  }
  return bundle;
}

/**
 * Derives a cryptographic key from a password and salt.
 * @param {string} pass The user's password.
 * @param {Uint8Array} salt A random salt.
 * @param {number} iterations The number of PBKDF2 iterations.
 * @returns {Promise<CryptoKey>} The derived AES-GCM key.
 */
async function deriveKey(pass, salt, iterations) {
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypts a plaintext message with a password.
 * @param {string} pass The user's password.
 * @param {string} plaintext The message to encrypt.
 * @param {number} [iterations=KDF_ITERATIONS] Override iteration count (for tests).
 * @returns {Promise<object>} An object containing the encrypted data and parameters.
 */
async function encryptMessage(pass, plaintext, iterations = KDF_ITERATIONS) {
  const salt = rand(16);
  const iv = rand(12);
  const key = await deriveKey(pass, salt, iterations);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));
  return {
    v: APP_VERSION,
    alg: ALG_ID,
    iv: b64.to(iv),
    salt: b64.to(salt),
    iters: iterations,
    ct: b64.to(ct),
  };
}

/**
 * Decrypts a bundle of encrypted data with a password.
 * @param {string} pass The user's password.
 * @param {object} bundle The encrypted data bundle.
 * @returns {Promise<string>} The decrypted plaintext message.
 * @throws {Error} If the iteration count falls outside the supported range.
 */
async function decryptMessage(pass, bundle) {
  // Reject messages we can't actually handle before spending KDF time.
  if (bundle.alg && bundle.alg !== ALG_ID) {
    throw new Error('Unsupported encryption algorithm in message');
  }
  // bundle.v is deliberately NOT checked against APP_VERSION: the app
  // version is bumped for cache-busting UI releases, not format changes, so
  // a sender on a newer build must still reach a recipient on a cached
  // older one.
  const iv = b64.from(bundle.iv);
  const salt = b64.from(bundle.salt);
  const iterations = Number(bundle.iters || KDF_ITERATIONS);
  // Prevent downgrade attacks by enforcing minimum iterations, and bound
  // the maximum so a crafted bundle can't hang the tab on PBKDF2.
  if (iterations < MIN_KDF_ITERATIONS) {
    throw new Error('Security parameters below acceptable threshold');
  }
  // Prevent denial of service from a bundle demanding an absurd workload
  if (iterations > MAX_KDF_ITERATIONS) {
    throw new Error('Security parameters above supported range');
  }
  const key = await deriveKey(pass, salt, iterations);
  const ptBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, b64.from(bundle.ct));
  return dec.decode(ptBuf);
}

// --- File encryption ---
//
// A locked file is binary, so a photo doesn't grow by a third the way the
// base64 text armor would make it. Layout (integers are big-endian):
//
//   0   7   magic "CIPHERF"
//   7   1   format version (FILE_VERSION, independent of APP_VERSION)
//   8   4   PBKDF2 iterations
//   12  16  salt
//   28  12  AES-GCM iv
//   40  ..  AES-GCM ciphertext, including its 16-byte tag
//
// The 40 header bytes are authenticated as additional data. The plaintext
// is a 4-byte length, that many bytes of JSON {name, type}, then the file
// itself, so the original name never appears outside the encryption.
const FILE_MAGIC = enc.encode('CIPHERF');
const FILE_VERSION = 1;
const FILE_HEADER_BYTES = 40;
const FILE_TAG_BYTES = 16;
// WebCrypto has no streaming AES-GCM, so the whole file sits in memory a few
// times over. This keeps phones from running out.
const MAX_FILE_BYTES = 100 * 1024 * 1024;

/** True if the bytes start like a locked file, whatever its version. */
function isLockedFile(bytes) {
  return bytes.length > FILE_MAGIC.length && FILE_MAGIC.every((b, i) => bytes[i] === b);
}

/**
 * Makes a file name that came out of a locked file safe to show and save:
 * no path, no control characters, no text-direction overrides (which can
 * make "gpj.exe" display as "exe.jpg").
 */
function safeFileName(name) {
  const clean = String(name ?? '')
    .split(/[\\/]/).pop()
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
    .replace(/^\.+/, '');
  if (!clean) return 'unlocked-file';
  if (clean.length <= 200) return clean;
  const ext = (clean.match(/\.[^.]{1,15}$/) || [''])[0];
  return clean.slice(0, 200 - ext.length) + ext;
}

/**
 * Passes through types a browser only displays. Anything that could run as
 * a page on this origin (HTML, SVG) or is unknown becomes a plain download.
 */
function safeFileType(type) {
  return /^(image\/(jpeg|png|gif|webp|avif|heic|heif)|(audio|video)\/[a-z0-9.+-]+|application\/pdf|text\/plain)$/.test(type)
    ? type
    : 'application/octet-stream';
}

/**
 * Encrypts a file with a password.
 * @param {string} pass The user's password.
 * @param {{name: string, type: string, bytes: Uint8Array}} file
 * @param {number} [iterations=KDF_ITERATIONS] Override iteration count (for tests).
 * @returns {Promise<Uint8Array>} The locked file.
 */
async function encryptFile(pass, file, iterations = KDF_ITERATIONS) {
  if (file.bytes.byteLength > MAX_FILE_BYTES) throw new Error('File too large');
  const salt = rand(16);
  const iv = rand(12);
  const header = new Uint8Array(FILE_HEADER_BYTES);
  header.set(FILE_MAGIC, 0);
  header[7] = FILE_VERSION;
  new DataView(header.buffer).setUint32(8, iterations);
  header.set(salt, 12);
  header.set(iv, 28);

  const meta = enc.encode(JSON.stringify({ name: file.name, type: file.type }));
  const plain = new Uint8Array(4 + meta.length + file.bytes.length);
  new DataView(plain.buffer).setUint32(0, meta.length);
  plain.set(meta, 4);
  plain.set(file.bytes, 4 + meta.length);

  const key = await deriveKey(pass, salt, iterations);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: header }, key, plain);
  const out = new Uint8Array(header.length + ct.byteLength);
  out.set(header, 0);
  out.set(new Uint8Array(ct), header.length);
  return out;
}

/**
 * Decrypts a locked file. The returned name and type are already sanitized.
 * @param {string} pass The user's password.
 * @param {Uint8Array} locked The locked file's bytes.
 * @returns {Promise<{name: string, type: string, bytes: Uint8Array}>}
 */
async function decryptFile(pass, locked) {
  if (!isLockedFile(locked) || locked.length < FILE_HEADER_BYTES + FILE_TAG_BYTES + 4) {
    throw new Error('Not a locked file');
  }
  if (locked[7] !== FILE_VERSION) throw new Error('Unsupported file version');
  const header = locked.slice(0, FILE_HEADER_BYTES);
  const iterations = new DataView(header.buffer).getUint32(8);
  // Same bounds as messages: the header is attacker-controlled input.
  if (iterations < MIN_KDF_ITERATIONS) {
    throw new Error('Security parameters below acceptable threshold');
  }
  if (iterations > MAX_KDF_ITERATIONS) {
    throw new Error('Security parameters above supported range');
  }
  const salt = header.slice(12, 28);
  const iv = header.slice(28, 40);
  const key = await deriveKey(pass, salt, iterations);
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: header }, key, locked.subarray(FILE_HEADER_BYTES),
  ));
  const metaEnd = 4 + new DataView(plain.buffer).getUint32(0);
  if (metaEnd > plain.length) throw new Error('Damaged file details');
  const meta = JSON.parse(dec.decode(plain.subarray(4, metaEnd)));
  return {
    name: safeFileName(meta?.name),
    type: safeFileType(meta?.type),
    bytes: plain.subarray(metaEnd),
  };
}

// Export for browsers (window.CipherCrypto) and Node.js (module.exports)
const CipherCrypto = {
  APP_VERSION, KDF_ITERATIONS, MIN_KDF_ITERATIONS, MAX_KDF_ITERATIONS, DEBOUNCE_DELAY,
  enc, dec, b64, rand,
  formatCiphertext, parseCiphertext, deriveKey, encryptMessage, decryptMessage,
  MAX_FILE_BYTES, FILE_HEADER_BYTES, encryptFile, decryptFile, isLockedFile, safeFileName, safeFileType,
};

if (typeof window !== 'undefined') {
  window.CipherCrypto = CipherCrypto;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = CipherCrypto;
}

})();
