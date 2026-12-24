(() => {
  "use strict";

  // --- Import crypto primitives from shared module ---
  const {
    APP_VERSION, KDF_ITERATIONS, DEBOUNCE_DELAY,
    formatCiphertext, parseCiphertext, encryptMessage, decryptMessage,
    MAX_FILE_BYTES, encryptFile, decryptFile, isLockedFile,
  } = window.CipherCrypto;

  // --- DOM Element Selection ---
  const $ = sel => document.querySelector(sel);
  const passEl = $('#pass');
  const ptEl = $('#pt'), ctEl = $('#ct');
  const resultOverlay = $('#resultOverlay');
  const resultTitleEl = $('#resultTitle');
  const resultContentEl = $('#resultContent');
  const resultQrWrap = $('#resultQrWrap');
  const resultQrCanvas = $('#resultQrCanvas');
  const resultHintEl = $('#resultHint');
  const statusEl = $('#status');
  const encryptBtn = $('#encryptBtn');
  const decryptBtn = $('#decryptBtn');
  const clearAllBtn = $('#clearAllBtn');
  const togglePassBtn = $('#togglePassBtn');
  const generatePassBtn = $('#generatePassBtn');
  const selfTestBtn = $('#selfTestBtn');
  const resultCopyBtn = $('#resultCopyBtn');
  const resultLinkBtn = $('#resultLinkBtn');
  const resultQrBtn = $('#resultQrBtn');
  const resultReplyBtn = $('#resultReplyBtn');
  const resultDoneBtn = $('#resultDoneBtn');
  const navEncrypt = $('#nav-encrypt');
  const navDecrypt = $('#nav-decrypt');
  const tabEncrypt = $('#tab-encrypt');
  const tabDecrypt = $('#tab-decrypt');
  const strengthEl = $('#strength');
  const appVersionEl = $('#appVersion');
  const composeEl = $('.compose');
  const resultFileEl = $('#resultFile');
  const resultFileActions = $('#resultFileActions');
  const resultSaveFileBtn = $('#resultSaveFileBtn');
  const resultShareFileBtn = $('#resultShareFileBtn');
  const charCountEls = document.querySelectorAll('.char-count');

  // Keep the header badge in sync with the real app version.
  if (appVersionEl) appVersionEl.textContent = `v${APP_VERSION}`;

  // --- Ambient FX bridge ---
  // Purely cosmetic. Tells the dither field (dither-bg.js) and the CSS what
  // the app is doing so motion can follow the user. Never touches secrets:
  // only an event kind and a screen position leave this function.
  const rootEl = document.documentElement;
  function fx(kind, el) {
    const field = window.DitherField;
    if (!field || typeof field.pulse !== 'function') return;
    let x, y;
    if (el && el.getBoundingClientRect) {
      const r = el.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    try { field.pulse(kind, x, y); } catch { /* cosmetic only */ }
  }
  function activeActionBtn() {
    return navEncrypt.classList.contains('active') ? encryptBtn : decryptBtn;
  }

  // --- State ---
  let isProcessing = false;
  // Result-mode flags control which extra buttons are visible on the modal.
  // 'plaintext'  = decryption result (no QR/Link, but Reply)
  // 'ciphertext' = encryption result (QR + Link, no Reply)
  let lastResultMode = null;
  // Element that had focus before the result modal opened — restored on close.
  let lastFocusedEl = null;
  // Messages longer than this produce ciphertext blocks that may exceed
  // what some messengers will relay intact.
  const LONG_MESSAGE_WARN_CHARS = 20000;
  // Session passphrase: held only in memory for the lifetime of the page
  // (never persisted). Lets Reply prefills work without re-typing.
  // Not used for anything except the Reply shortcut.
  let sessionPassphrase = '';

  // File chosen on each tab, and the UI that stands in for that tab's textarea.
  const filePickers = {
    encrypt: { file: null, textEl: ptEl, id: 'encFile' },
    decrypt: { file: null, textEl: ctEl, id: 'decFile' },
  };
  // Encrypted files all get this name: the real one travels inside the file.
  const LOCKED_FILE_NAME = 'secret.cipher';
  // Room for the header and file details on top of the largest original.
  const MAX_LOCKED_BYTES = MAX_FILE_BYTES + 64 * 1024;
  const EMAIL_LIMIT_BYTES = 20 * 1024 * 1024;
  // The file on offer in the result modal: { file, source, saved }.
  let resultFile = null;

  // --- Utility Functions ---

  /**
   * Creates a debounced function that delays invocation.
   */
  function debounce(fn, delay) {
    let timeoutId;
    return (...args) => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => fn(...args), delay);
    };
  }

  /**
   * Triggers a short vibration on supported devices.
   */
  function vibrate() {
    if ('vibrate' in navigator) {
      navigator.vibrate(50);
    }
  }

  // --- Character Count ---

  /**
   * Updates the character count display for the active textarea.
   */
  function updateCharCount() {
    const isEncrypt = isEncryptTab();
    const activeTextarea = isEncrypt ? ptEl : ctEl;
    // A chosen file replaces the text, so counting hidden text would mislead.
    const count = activeFilePicker().file ? 0 : activeTextarea.value.length;
    charCountEls.forEach(el => {
      el.textContent = count > 0 ? `${count.toLocaleString()} chars` : '';
    });
  }

  // --- UI Functions ---

  /**
   * Displays a status message to the user.
   */
  function setStatus(msg, type = 'muted') {
    statusEl.textContent = msg;
    statusEl.className = 'status';
    if (type !== 'muted') statusEl.classList.add(type);
    if (type === 'danger') fx('error', activeActionBtn());
    if (msg) {
      statusEl.classList.add('visible');
    } else {
      statusEl.classList.remove('visible');
    }
  }

  /**
   * Validation failure: show why, then put the cursor where the fix goes.
   * On phones the status line can sit below the fold, so focusing the
   * field is what actually tells the user where to look.
   */
  function needs(el, msg) {
    setStatus(msg, 'danger');
    el.focus();
  }

  /**
   * Sets the processing state on action buttons.
   * Disables buttons and shows loading text during crypto operations.
   */
  function setProcessing(processing) {
    isProcessing = processing;
    encryptBtn.disabled = processing;
    decryptBtn.disabled = processing;
    rootEl.toggleAttribute('data-busy', processing);
    if (processing) fx('busy', activeActionBtn());

    if (processing) {
      // Store original text and replace with processing indicator
      encryptBtn.dataset.originalText = encryptBtn.textContent;
      decryptBtn.dataset.originalText = decryptBtn.textContent;
      encryptBtn.textContent = 'Working\u2026';
      decryptBtn.textContent = 'Working\u2026';
      encryptBtn.classList.add('processing');
      decryptBtn.classList.add('processing');
    } else {
      encryptBtn.textContent = encryptBtn.dataset.originalText || 'Encrypt';
      decryptBtn.textContent = decryptBtn.dataset.originalText || 'Decrypt';
      encryptBtn.classList.remove('processing');
      decryptBtn.classList.remove('processing');
    }
  }

  /**
   * Shows the result modal with a title, content, and mode-driven actions.
   * @param {'encrypted'|'decrypted'} mode What kind of result this is.
   *   'encrypted' shows Link/QR buttons (good for sending to B).
   *   'decrypted' shows Reply (good for continuing the conversation).
   * @param {string} content The text to show in the textarea.
   * @param {object} [opts]
   * @param {string} [opts.hint] Optional hint copy shown under the textarea.
   */
  async function showResult(mode, content, opts = {}) {
    lastResultMode = mode;
    // By now setProcessing() has disabled the clicked button, which drops
    // focus to <body>; fall back to the button that produced the result so
    // closing the modal doesn't strand focus on its hidden Close button.
    const prevFocus = document.activeElement;
    lastFocusedEl = prevFocus && prevFocus !== document.body ? prevFocus : activeActionBtn();
    const isEncrypted = mode === 'encrypted';
    resultTitleEl.textContent = isEncrypted ? 'Encrypted' : 'Decrypted';
    resultContentEl.value = content;
    // Let the modal grow out of the button that produced it.
    const origin = activeActionBtn().getBoundingClientRect();
    if (origin.width) {
      resultOverlay.style.setProperty('--ox', `${origin.left + origin.width / 2}px`);
      resultOverlay.style.setProperty('--oy', `${origin.top + origin.height / 2}px`);
    }
    resultOverlay.classList.add('active');
    fx('done', activeActionBtn());

    // Auto-expand textarea to fit content
    autoExpandTextarea(resultContentEl);

    // Auto-select text for easy copying
    setTimeout(() => {
      resultContentEl.focus();
      resultContentEl.select();
    }, 100);

    // Auto-copy to clipboard
    try {
      await navigator.clipboard.writeText(content);
      resultCopyBtn.textContent = 'Copied';
      resultCopyBtn.classList.add('copied');
      setTimeout(() => {
        resultCopyBtn.textContent = 'Copy';
        resultCopyBtn.classList.remove('copied');
      }, 2000);
    } catch {
      setStatus('Auto-copy unavailable. Select the text above to copy it manually', 'muted');
    }

    // Mode-driven extra controls
    resultLinkBtn.hidden = !isEncrypted;
    resultQrBtn.hidden = !isEncrypted;
    resultReplyBtn.hidden = isEncrypted;
    resultQrWrap.hidden = true; // hidden until QR button is toggled

    // Show contextual hint under the textarea
    if (opts.hint) {
      resultHintEl.innerHTML = opts.hint;
      resultHintEl.hidden = false;
    } else {
      resultHintEl.hidden = true;
    }
  }

  /**
   * Auto-expands a textarea to fit its content.
   */
  function autoExpandTextarea(el) {
    el.style.height = 'auto';
    const maxH = Math.min(el.scrollHeight, window.innerHeight * 0.5);
    el.style.height = Math.max(140, maxH) + 'px';
  }

  /**
   * Hides the result modal and resets all controls to default.
   */
  function hideResult() {
    resultOverlay.classList.remove('active');
    // An error from a modal action (clipboard, QR) is moot once it closes;
    // don't leave it tinting the compose card underneath.
    if (statusEl.classList.contains('danger')) setStatus('');
    // Don't leave a decrypted message (or ciphertext) sitting in the DOM
    resultContentEl.value = '';
    resultContentEl.hidden = false;
    resultCopyBtn.textContent = 'Copy';
    resultCopyBtn.classList.remove('copied');
    resultContentEl.style.height = '';
    resultQrWrap.hidden = true;
    resultHintEl.hidden = true;
    lastResultMode = null;
    clearResultFile();
    if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') {
      lastFocusedEl.focus();
    }
    lastFocusedEl = null;
  }

  /**
   * Encodes the current result content as a #d=... URL fragment on the
   * current page. The fragment is never sent to servers — it stays client-side.
   * @returns {string} The full shareable URL.
   */
  function buildShareLink() {
    const content = resultContentEl.value;
    if (!content) return '';
    const encoded = btoa(unescape(encodeURIComponent(content)));
    const base = `${location.origin}${location.pathname}`;
    return `${base}#d=${encoded}`;
  }

  /**
   * Renders a QR code onto the result modal canvas. Hides the textarea
   * while the QR is showing.
   */
  function showQrCode() {
    const url = buildShareLink();
    if (!url || typeof window.qrcode !== 'function') {
      setStatus('QR code generation unavailable', 'danger');
      return;
    }
    try {
      const qr = window.qrcode(0, 'L');
      qr.addData(url);
      qr.make();
      const moduleCount = qr.getModuleCount();
      // Spec requires a 4-module white quiet zone around the QR; most
      // scanners (and decoders like OpenCV) won't find the finder
      // patterns without it. Render the quiet zone as part of the canvas.
      const quietModules = 4;
      const targetTotal = 256; // aim for ~256px output, with 4-module border
      const qrPx = targetTotal - 2 * quietModules;
      const cellSize = Math.max(1, Math.floor(qrPx / moduleCount));
      const qrActual = cellSize * moduleCount;
      const actualSize = qrActual + 2 * quietModules * cellSize;
      resultQrCanvas.width = actualSize;
      resultQrCanvas.height = actualSize;
      const ctx = resultQrCanvas.getContext('2d');
      // Fill the entire canvas white — this provides the quiet zone
      // around the QR data area.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, actualSize, actualSize);
      ctx.fillStyle = '#000000';
      const offset = quietModules * cellSize;
      for (let r = 0; r < moduleCount; r++) {
        for (let c = 0; c < moduleCount; c++) {
          if (qr.isDark(r, c)) {
            ctx.fillRect(
              offset + c * cellSize,
              offset + r * cellSize,
              cellSize,
              cellSize,
            );
          }
        }
      }
      resultContentEl.hidden = true;
      resultQrWrap.hidden = false;
    } catch (err) {
      console.error(err);
      setStatus('Couldn\u2019t make the QR code. Use Copy or Link instead.', 'danger');
    }
  }

  /**
   * Hides the QR code and shows the textarea again.
   */
  function hideQrCode() {
    resultQrWrap.hidden = true;
    resultContentEl.hidden = false;
  }

  /**
   * Copies the shareable #d= URL to the clipboard (not just the ciphertext).
   * Useful when the recipient is on the same network or you'll send them a link.
   */
  async function copyShareLink() {
    const url = buildShareLink();
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      resultLinkBtn.textContent = 'Copied';
      resultLinkBtn.classList.add('copied');
      setTimeout(() => {
        resultLinkBtn.textContent = 'Link';
        resultLinkBtn.classList.remove('copied');
      }, 1500);
    } catch (err) {
      console.error(err);
      setStatus('Couldn\u2019t copy the link. Allow clipboard access and try again.', 'danger');
    }
  }

  /**
   * Fills the encrypt tab with the just-decrypted message, switches to it,
   * and seeds the passphrase field with the session passphrase (so a Reply
   * is one click away). Cleared if the user edits the passphrase.
   */
  function replyWithDecrypted() {
    const replyText = resultContentEl.value;
    if (!replyText) return;
    // Hide modal first so the textarea reflow doesn't look broken.
    // hideResult() wipes the textarea, so replyText is captured above.
    hideResult();
    // Switch to encrypt tab
    switchTab('encrypt');
    // Prefill the message and passphrase (in-memory only)
    setFile('encrypt', null);
    ptEl.value = replyText;
    if (sessionPassphrase) passEl.value = sessionPassphrase;
    updateCharCount();
    setStatus('Ready to reply. Tweak the message and press Enter', 'muted');
    ptEl.focus();
  }

  /**
   * On page load: if the URL fragment contains a #d=... payload, treat it
   * as a shared ciphertext, prefill the decrypt textarea, and switch tabs.
   * The fragment is then cleared from the address bar so it doesn't linger
   * in browser history or get bookmarked.
   */
  function consumeShareFragment() {
    const hash = location.hash || '';
    const match = hash.match(/^#d=(.+)$/);
    if (!match) return;
    try {
      const bytes = Uint8Array.from(atob(match[1]), c => c.charCodeAt(0));
      const decoded = new TextDecoder().decode(bytes);
      // Validate quickly: must look like one of our armored blocks
      if (decoded.includes('-----BEGIN SECRET MESSAGE-----') &&
          decoded.includes('-----END SECRET MESSAGE-----')) {
        setFile('decrypt', null);
        ctEl.value = decoded;
        switchTab('decrypt');
        setStatus('Encrypted message loaded. Type the passphrase and press Enter', 'muted');
      }
    } catch {
      // Bad fragment, ignore silently
    }
    // Clear the fragment from the address bar
    if (history.replaceState) {
      history.replaceState(null, '', location.pathname + location.search);
    } else {
      location.hash = '';
    }
  }

  /**
   * Switches between the Encrypt and Decrypt tabs.
   * Updates labels and character count to match active tab.
   */
  function switchTab(tabName) {
    const isEncrypt = tabName === 'encrypt';
    navEncrypt.classList.toggle('active', isEncrypt);
    tabEncrypt.classList.toggle('active', isEncrypt);
    tabDecrypt.classList.toggle('active', !isEncrypt);
    navDecrypt.classList.toggle('active', !isEncrypt);
    navEncrypt.setAttribute('aria-selected', isEncrypt ? 'true' : 'false');
    navDecrypt.setAttribute('aria-selected', isEncrypt ? 'false' : 'true');
    const prevMode = rootEl.dataset.mode;
    rootEl.dataset.mode = isEncrypt ? 'encrypt' : 'decrypt';
    if (prevMode !== rootEl.dataset.mode) fx('mode', isEncrypt ? navEncrypt : navDecrypt);

    // Update button labels
    encryptBtn.textContent = 'Encrypt';
    decryptBtn.textContent = 'Decrypt';

    // Update dynamic labels and placeholders based on active tab
    const ptLabel = document.querySelector('label[for="pt"]');
    const ctLabel = document.querySelector('label[for="ct"]');
    if (ptLabel) ptLabel.textContent = isEncrypt ? 'Input message' : 'Plaintext';
    if (ctLabel) ctLabel.textContent = isEncrypt ? 'Encrypted data' : 'Paste encrypted message';

    // Update placeholders to match context
    ptEl.placeholder = isEncrypt ? 'Type your secret message here\u2026' : 'Type the message you want to protect\u2026';
    ctEl.placeholder = isEncrypt ? 'Paste encrypted message here\u2026' : 'Paste the encrypted message you received\u2026';

    // Update character count for active textarea
    updateCharCount();
  }

  /**
   * Returns whether the encrypt tab is currently active.
   */
  function isEncryptTab() {
    return navEncrypt.classList.contains('active');
  }

  /**
   * Updates the password strength meter based on input.
   * Sets aria-valuenow (0 to 3) and aria-valuetext for screen readers.
   *
   * Scoring: 0-6 points based on length, character class diversity.
   * Multi-word diceware-style passphrases (3+ words separated by
   * hyphens or spaces) get a bonus — they don't have upper-case or
   * digits, but they have high entropy.
   */
  function updatePasswordStrength() {
    const pass = passEl.value;
    let score = 0;
    if (pass.length > 8) score++;
    if (pass.length > 12) score++;
    if (/[A-Z]/.test(pass)) score++;
    if (/[a-z]/.test(pass)) score++;
    if (/[0-9]/.test(pass)) score++;
    if (/[^A-Za-z0-9]/.test(pass)) score++;
    // Multi-word passphrase bonus (e.g. "word1-word2-word3-word4").
    // Count words by splitting on spaces or hyphens; 3+ words = +1.
    const wordCount = (pass.match(/[\s\-]+/g) || []).length + (pass ? 1 : 0);
    if (wordCount >= 3) score += 1;

    strengthEl.className = '';
    let label = '';
    let level = 0;
    if (!pass) {
      // No password entered
      strengthEl.removeAttribute('aria-valuetext');
      strengthEl.setAttribute('aria-valuenow', '0');
    } else if (score >= 5) {
      strengthEl.classList.add('strong');
      label = 'Strong';
      level = 3;
    } else if (score >= 3) {
      strengthEl.classList.add('medium');
      label = 'Medium';
      level = 2;
    } else {
      strengthEl.classList.add('weak');
      label = 'Weak';
      level = 1;
    }
    if (label) {
      strengthEl.setAttribute('aria-valuetext', label);
      strengthEl.setAttribute('aria-valuenow', String(level));
    }
  }

  /**
   * Resets the application to its initial state.
   * Requires double-click confirmation to prevent accidental data loss.
   * Also wipes the in-memory session passphrase.
   */
  let resetConfirmTimeout = null;
  function resetApp() {
    // If there's nothing to clear, just reset the button state
    const hasContent = passEl.value || ptEl.value || ctEl.value
      || filePickers.encrypt.file || filePickers.decrypt.file;
    if (!hasContent) {
      clearAllBtn.textContent = 'Clear all';
      clearAllBtn.classList.remove('confirm');
      return;
    }

    // First click: ask for confirmation
    if (!clearAllBtn.classList.contains('confirm')) {
      clearAllBtn.textContent = 'Confirm clear?';
      clearAllBtn.classList.add('confirm');

      // Reset button after 3 seconds if no second click
      resetConfirmTimeout = setTimeout(() => {
        clearAllBtn.textContent = 'Clear all';
        clearAllBtn.classList.remove('confirm');
      }, 3000);
      return;
    }

    // Second click: confirmed
    clearTimeout(resetConfirmTimeout);
    clearAllBtn.textContent = 'Clear all';
    clearAllBtn.classList.remove('confirm');

    ptEl.value = '';
    ctEl.value = '';
    passEl.value = '';
    resultContentEl.value = '';
    setFile('encrypt', null);
    setFile('decrypt', null);
    sessionPassphrase = ''; // forget the in-memory passphrase
    updatePasswordStrength();
    switchTab('encrypt');
    setStatus('System reset');
  }

  // --- Event Handlers ---

  /**
   * Handles the encryption process when the encrypt button is clicked.
   */
  async function handleEncrypt() {
    if (isProcessing) return;
    vibrate();
    try {
      // Only the emptiness check is trimmed — the passphrase and the
      // message are encrypted exactly as typed, whitespace included.
      const pass = passEl.value;
      if (!pass.trim()) {
        return needs(passEl, 'Type the passphrase you and B agreed on first');
      }
      if (filePickers.encrypt.file) return await handleEncryptFile(pass);
      const plaintext = ptEl.value;
      if (!plaintext.trim()) {
        return needs(ptEl, 'Type the message you want to protect');
      }
      setProcessing(true);
      setStatus('Encrypting\u2026');
      const bundle = await encryptMessage(pass, plaintext);
      const formattedCiphertext = formatCiphertext(bundle);
      // Remember the passphrase in memory for the Reply shortcut.
      // Never persisted, cleared on tab close or Clear All.
      sessionPassphrase = pass;
      const isLongMessage = plaintext.length > LONG_MESSAGE_WARN_CHARS;
      const longWarning = isLongMessage
        ? '<strong>Long message.</strong> The encrypted block will be large, and some messengers may cut it off. '
        : '';
      showResult('encrypted', formattedCiphertext, {
        hint: longWarning + 'The armored block above works in any messenger. Paste it into Signal, iMessage, WhatsApp, or email. <strong>Send the passphrase to B separately.</strong> Do it in person, on a call, or in a separate message. Never text it with the message. The Link button gives B a one-tap URL. QR is for in-person handoff only.',
      });
      setStatus('Encrypted');
      // Auto-clear the plaintext from the input so it doesn't sit on screen
      ptEl.value = '';
      updateCharCount();
    } catch (err) {
      console.error(err);
      setStatus('Couldn\u2019t encrypt. Try again, and run the self-test at the bottom of the page if it keeps failing.', 'danger');
    } finally {
      setProcessing(false);
    }
  }

  /**
   * Handles the decryption process when the decrypt button is clicked.
   */
  async function handleDecrypt() {
    if (isProcessing) return;
    vibrate();
    try {
      const pass = passEl.value;
      if (!pass.trim()) {
        return needs(passEl, 'Type the passphrase you and B agreed on first');
      }
      if (filePickers.decrypt.file) return await handleDecryptFile(pass);
      const raw = ctEl.value.trim();
      if (!raw) {
        return needs(ctEl, 'Paste the encrypted message B sent you');
      }
      let bundle;
      try {
        bundle = parseCiphertext(raw);
      } catch {
        return needs(ctEl, 'That doesn\u2019t look like a CIPHER message. Check the BEGIN/END markers');
      }
      setProcessing(true);
      setStatus('Decrypting\u2026');
      const msg = await decryptMessage(pass, bundle);
      // Remember the passphrase in memory for the Reply shortcut
      sessionPassphrase = pass;
      showResult('decrypted', msg, {
        hint: 'Tap <strong>Reply</strong> below to send a message back. The passphrase stays in memory for this tab only. Close the tab and it\u2019s gone.',
      });
      setStatus('Decrypted');
    } catch (err) {
      if (err.message?.startsWith('Security parameters')) {
        console.error(err);
        setStatus('Couldn\u2019t decrypt. This message uses security settings outside the range this app accepts, so ask B to send it again.', 'danger');
      } else if (err.message?.startsWith('Unsupported encryption algorithm')) {
        console.error(err);
        setStatus('Couldn\u2019t decrypt. This message uses a type of encryption this app doesn\u2019t support, so ask B to send it again from Cipher.', 'danger');
      } else {
        setStatus('Couldn\u2019t decrypt. Double-check the passphrase and try again', 'danger');
      }
    } finally {
      setProcessing(false);
    }
  }

  // --- Files ---

  function activeFilePicker() {
    return filePickers[isEncryptTab() ? 'encrypt' : 'decrypt'];
  }

  function formatSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  /** Fills a .file-chip. textContent only: names can come from anyone. */
  function fillFileChip(chip, name, size) {
    chip.querySelector('.file-name').textContent = name;
    chip.querySelector('.file-size').textContent = size === null ? '' : formatSize(size);
  }

  /**
   * Chooses (or with null, removes) the file for a tab and swaps it with the
   * textarea. Text already typed stays in the textarea and comes back.
   */
  function setFile(tab, file) {
    const picker = filePickers[tab];
    picker.file = file;
    const chip = $(`#${picker.id}Chip`);
    fillFileChip(chip, file ? file.name : '', file ? file.size : null);
    chip.hidden = !file;
    picker.textEl.hidden = !!file;
    document.querySelector(`label[for="${picker.textEl.id}"]`).hidden = !!file;
    $(`#${picker.id}Title`).hidden = !file;
    $(`#${picker.id}Pick`).hidden = !!file;
    // Without this, picking the same file again wouldn't fire "change".
    $(`#${picker.id}Input`).value = '';
    updateCharCount();
  }

  /** Accepts a picked or dropped file, or says why not. */
  function chooseFile(tab, file) {
    if (isProcessing) return;
    const limit = tab === 'encrypt' ? MAX_FILE_BYTES : MAX_LOCKED_BYTES;
    if (file.size > limit) {
      setStatus(`That file is ${formatSize(file.size)}. The limit is ${formatSize(MAX_FILE_BYTES)}`, 'danger');
      return;
    }
    setFile(tab, file);
    setStatus('');
    (tab === 'encrypt' ? encryptBtn : decryptBtn).focus();
  }

  async function readFile(file) {
    try {
      return new Uint8Array(await file.arrayBuffer());
    } catch (err) {
      console.error(err);
      throw new Error('Unreadable file');
    }
  }

  async function handleEncryptFile(pass) {
    const source = filePickers.encrypt.file;
    setProcessing(true);
    setStatus('Encrypting your file\u2026');
    try {
      const bytes = await readFile(source);
      const locked = await encryptFile(pass, { name: source.name, type: source.type, bytes });
      const file = new File([locked], LOCKED_FILE_NAME, { type: 'application/octet-stream' });
      const large = file.size > EMAIL_LIMIT_BYTES
        ? '<strong>Large file.</strong> It may be too big for email. '
        : '';
      showFileResult('encrypt', file, source, large + 'Save or share this file, then send it to B. B opens Cipher, picks <strong>Decrypt</strong>, then <strong>Use a file</strong>. The original name is hidden inside. If a chat app offers to send it as a photo, choose file or document. <strong>Send the passphrase separately.</strong>');
      setStatus('File encrypted');
    } catch (err) {
      setStatus(err.message === 'Unreadable file'
        ? 'Couldn\u2019t read that file. Remove it and pick it again'
        : 'Couldn\u2019t encrypt that file. If it\u2019s large, try a smaller one', 'danger');
      console.error(err);
    }
  }

  async function handleDecryptFile(pass) {
    const source = filePickers.decrypt.file;
    setProcessing(true);
    setStatus('Decrypting your file\u2026');
    try {
      const locked = await readFile(source);
      if (!isLockedFile(locked)) throw new Error('Not a locked file');
      const { name, type, bytes } = await decryptFile(pass, locked);
      const file = new File([bytes], name, { type });
      showFileResult('decrypt', file, source, 'Only open it if you trust who sent it. Once you save it, the copy on your device isn\u2019t encrypted.');
      setStatus('File decrypted');
    } catch (err) {
      console.error(err);
      let msg = 'Couldn\u2019t decrypt. Check the passphrase. If it\u2019s right, the file was damaged on the way, so ask B to send it again';
      if (err.message === 'Unreadable file') {
        msg = 'Couldn\u2019t read that file. Remove it and pick it again';
      } else if (err.message === 'Not a locked file') {
        msg = 'That file wasn\u2019t encrypted with Cipher. Look for one ending in .cipher';
      } else if (err.message === 'Unsupported file version') {
        msg = 'That file came from a newer version of Cipher. Reload this page and try again';
      } else if (err.message?.startsWith('Security parameters')) {
        msg = 'That file uses security settings this app doesn\u2019t accept. Ask B to encrypt it again';
      }
      setStatus(msg, 'danger');
    }
  }

  /**
   * Shows the result modal for a file: Save and Share instead of the text
   * box and its Copy, Link and QR buttons. hideResult() undoes it.
   */
  function showFileResult(tab, file, source, hint) {
    resultFile = { tab, file, source, saved: false };
    lastFocusedEl = activeActionBtn();
    resultTitleEl.textContent = tab === 'encrypt' ? 'File encrypted' : 'File decrypted';
    fillFileChip(resultFileEl, file.name, file.size);
    resultFileEl.hidden = false;
    resultFileActions.hidden = false;
    resultContentEl.hidden = true;
    resultCopyBtn.parentElement.hidden = true;
    resultReplyBtn.hidden = true;
    resultQrWrap.hidden = true;
    resultShareFileBtn.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
    resultHintEl.innerHTML = hint; // static strings only, never file details
    resultHintEl.hidden = false;
    const origin = lastFocusedEl.getBoundingClientRect();
    resultOverlay.style.setProperty('--ox', `${origin.left + origin.width / 2}px`);
    resultOverlay.style.setProperty('--oy', `${origin.top + origin.height / 2}px`);
    resultOverlay.classList.add('active');
    fx('done', lastFocusedEl);
    setTimeout(() => resultSaveFileBtn.focus(), 100);
  }

  /** Drops the result file and gives the modal back to text results. */
  function clearResultFile() {
    if (!resultFile) return;
    const { tab, source, saved } = resultFile;
    resultFile = null;
    // Once it's saved, the picked file is done with. If the modal was closed
    // without saving, keep it so one tap makes the result again.
    if (saved && filePickers[tab].file === source) setFile(tab, null);
    fillFileChip(resultFileEl, '', null);
    resultFileEl.hidden = true;
    resultFileActions.hidden = true;
    resultCopyBtn.parentElement.hidden = false;
    resultSaveFileBtn.textContent = 'Save';
  }

  function saveResultFile() {
    if (!resultFile) return;
    const url = URL.createObjectURL(resultFile.file);
    const a = document.createElement('a');
    a.href = url;
    a.download = resultFile.file.name;
    document.body.append(a);
    a.click();
    a.remove();
    // The browser reads the blob after click() returns, so give it time.
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    resultFile.saved = true;
    resultSaveFileBtn.textContent = 'Save again';
  }

  async function shareResultFile() {
    if (!resultFile) return;
    const shared = resultFile;
    try {
      await navigator.share({ files: [shared.file] });
      shared.saved = true;
    } catch (err) {
      if (err.name === 'AbortError' || resultFile !== shared) return;
      console.error(err);
      // Some browsers only find out here that they won't share this type.
      resultShareFileBtn.hidden = true;
      resultHintEl.textContent = 'This browser can\u2019t share that kind of file. Tap Save, then attach it from your messenger.';
      resultSaveFileBtn.focus();
    }
  }

  function initFiles() {
    for (const [tab, picker] of Object.entries(filePickers)) {
      const input = $(`#${picker.id}Input`);
      $(`#${picker.id}Pick`).addEventListener('click', () => input.click());
      input.addEventListener('change', () => {
        if (input.files[0]) chooseFile(tab, input.files[0]);
      });
      $(`#${picker.id}Remove`).addEventListener('click', () => {
        if (isProcessing) return;
        setFile(tab, null);
        setStatus('');
        picker.textEl.focus();
      });
    }
    resultSaveFileBtn.addEventListener('click', saveResultFile);
    resultShareFileBtn.addEventListener('click', shareResultFile);

    // Drag and drop. The page handles file drags everywhere, because a missed
    // drop would otherwise navigate away and lose what was typed.
    const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    document.addEventListener('dragover', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      composeEl.classList.toggle('dropping', composeEl.contains(e.target));
    });
    document.addEventListener('dragleave', e => {
      if (!e.relatedTarget) composeEl.classList.remove('dropping');
    });
    document.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      composeEl.classList.remove('dropping');
      if (!composeEl.contains(e.target)) return;
      const files = e.dataTransfer.files;
      if (files.length > 1) return setStatus('One file at a time. Zip them first to send several', 'danger');
      if (files[0]) chooseFile(isEncryptTab() ? 'encrypt' : 'decrypt', files[0]);
    });
  }

  /**
   * Toggles the visibility of the password input field.
   */
  function togglePasswordVisibility() {
    const isPassword = passEl.type === 'password';
    passEl.type = isPassword ? 'text' : 'password';
    togglePassBtn.classList.toggle('showing', isPassword);
    togglePassBtn.setAttribute('aria-pressed', isPassword ? 'true' : 'false');
  }

  /**
   * Generates a random passphrase using EFF Diceware short wordlist.
   * Uses crypto.getRandomValues for unbiased selection.
   * @param {number} [wordCount=4] Number of words (4 = ~41 bits, 5 = ~52 bits)
   * @returns {string} Hyphen-separated passphrase
   */
  function generatePassphrase(wordCount = 4) {
    const list = window.EFF_DICEWARE_SHORT;
    if (!list || !Array.isArray(list) || list.length === 0) {
      throw new Error('Word list not loaded');
    }
    const words = [];
    // For each word, need log2(list.length) bits = log2(1296) = 10.34 bits.
    // Use rejection sampling: draw 16 bits at a time, reject >= 1296.
    const max = list.length;
    const randBuf = new Uint16Array(wordCount);
    crypto.getRandomValues(randBuf);
    for (let i = 0; i < wordCount; i++) {
      // Reject any value >= 1296 to avoid modulo bias
      // 65536 / 1296 = 50.57, so 50 * 1296 = 64800 max safe value
      let n = randBuf[i];
      while (n >= 50 * max) {
        const r = new Uint16Array(1);
        crypto.getRandomValues(r);
        n = r[0];
      }
      words.push(list[n % max]);
    }
    return words.join('-');
  }

  /**
   * Click handler for the Generate button. Creates a fresh passphrase,
   * places it in the passphrase field, makes it visible so the user can
   * read and copy it, and refreshes the strength meter.
   */
  function handleGeneratePassphrase() {
    try {
      const pass = generatePassphrase(4);
      passEl.value = pass;
      // Show the passphrase so the user can read it to share
      passEl.type = 'text';
      togglePassBtn.classList.add('showing');
      togglePassBtn.setAttribute('aria-pressed', 'true');
      updatePasswordStrength();
      passEl.focus();
      passEl.select();
      setStatus('Fresh passphrase generated. Share it with B on a call, then hide it', 'muted');
    } catch (err) {
      console.error(err);
      setStatus('Couldn\u2019t generate a passphrase. Reload the page and try again.', 'danger');
    }
  }

  /**
   * Runs an in-app self-test: encrypts and decrypts a known plaintext,
   * verifies the round-trip, and reports the KDF timing. Builds user
   * confidence that the browser's WebCrypto implementation is working.
   */
  async function runSelfTest() {
    const TEST_PASSPHRASE = 'cipher-self-test-' + Date.now();
    const TEST_PLAINTEXT = 'CIPHER self-test vector \u2728';
    try {
      setProcessing(true);
      setStatus('Self-test running\u2026');
      const t0 = performance.now();
      const bundle = await encryptMessage(TEST_PASSPHRASE, TEST_PLAINTEXT);
      const recovered = await decryptMessage(TEST_PASSPHRASE, bundle);
      const elapsed = Math.round(performance.now() - t0);
      if (recovered === TEST_PLAINTEXT) {
        setStatus(`Self-test passed (KDF took ${elapsed}ms)`, 'muted');
      } else {
        setStatus('Self-test failed: decrypted text does not match', 'danger');
      }
    } catch (err) {
      console.error(err);
      setStatus(`Self-test failed: ${err.message}`, 'danger');
    } finally {
      setProcessing(false);
    }
  }

  /**
   * Copies the content of the result modal to the clipboard.
   */
  async function copyResultToClipboard() {
    vibrate();
    const contentToCopy = resultContentEl.value;
    if (!contentToCopy) return;
    try {
      await navigator.clipboard.writeText(contentToCopy);
      resultCopyBtn.textContent = 'Copied';
      resultCopyBtn.classList.add('copied');
      setTimeout(() => {
        resultCopyBtn.textContent = 'Copy';
        resultCopyBtn.classList.remove('copied');
      }, 1500);
    } catch (err) {
      console.error(err);
      setStatus('Couldn\u2019t copy. Select the text and copy it manually.', 'danger');
    }
  }

  /**
   * Shares the result content using the Web Share API if available,
   * falls back to copying to clipboard.
   */
  async function shareResult() {
    const contentToShare = resultContentEl.value;
    if (!contentToShare) return;
    if (navigator.share) {
      try {
        await navigator.share({ text: contentToShare });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }
    await copyResultToClipboard();
  }

  /**
   * Initializes the application by setting up event listeners and initial states.
   */
  function init() {
    // Register service worker
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./service-worker.js');
      });
    }

    // Hide Share button when Web Share API is not available
    if (!navigator.share) {
      document.body.classList.add('no-share-api');
    }

    // Main action buttons
    encryptBtn.addEventListener('click', handleEncrypt);
    decryptBtn.addEventListener('click', handleDecrypt);

    // Clear All (requires double-click confirmation)
    clearAllBtn.addEventListener('click', resetApp);
    togglePassBtn.addEventListener('click', togglePasswordVisibility);
    generatePassBtn.addEventListener('click', handleGeneratePassphrase);
    if (selfTestBtn) selfTestBtn.addEventListener('click', runSelfTest);
    passEl.addEventListener('input', debounce(updatePasswordStrength, DEBOUNCE_DELAY));

    // Character count on textarea input
    ptEl.addEventListener('input', updateCharCount);
    ctEl.addEventListener('input', updateCharCount);

    // Typing sends a soft ripple through the dither field (position only).
    // It also means the user is fixing whatever went wrong, so let a
    // standing error (and the coral card tint keyed off it) settle.
    for (const el of [passEl, ptEl, ctEl]) {
      el.addEventListener('input', () => {
        fx('key', el);
        if (statusEl.classList.contains('danger')) setStatus('');
      });
    }

    // Modal buttons and overlay
    resultCopyBtn.addEventListener('click', copyResultToClipboard);
    resultLinkBtn.addEventListener('click', copyShareLink);
    resultQrBtn.addEventListener('click', () => {
      if (resultQrWrap.hidden) showQrCode();
      else hideQrCode();
    });
    resultReplyBtn.addEventListener('click', replyWithDecrypted);
    resultDoneBtn.addEventListener('click', hideResult);
    resultOverlay.addEventListener('click', (e) => {
      if (e.target === resultOverlay) hideResult();
    });

    // Share button
    const resultShareBtn = $('#resultShareBtn');
    if (resultShareBtn) {
      resultShareBtn.addEventListener('click', shareResult);
    }

    initFiles();

    // Tab navigation
    navEncrypt.addEventListener('click', () => switchTab('encrypt'));
    navDecrypt.addEventListener('click', () => switchTab('decrypt'));

    // Keyboard shortcuts
    document.addEventListener('keydown', handleKeyboard);

    // On load: if the page was opened via a #d=... share link, consume it.
    consumeShareFragment();
  }

  /**
   * Global keyboard shortcut handler.
   */
  function handleKeyboard(e) {
    // Escape closes the result modal
    if (e.key === 'Escape' && resultOverlay.classList.contains('active')) {
      e.preventDefault();
      hideResult();
      return;
    }

    // Tab is trapped inside the result modal while it's open
    if (e.key === 'Tab' && resultOverlay.classList.contains('active')) {
      const focusables = [...resultOverlay.querySelectorAll('button, textarea, input, select, [href], [tabindex]')]
        .filter(el => !el.hidden && !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const outside = !resultOverlay.contains(active);
      if (e.shiftKey ? (active === first || outside) : (active === last || outside)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
      return;
    }

    // Enter triggers encrypt/decrypt, but must not swallow activation of
    // whatever the user actually has focused (buttons, tabs, links) or
    // interrupt typing in a textarea.
    const target = e.target instanceof Element ? e.target : null;
    if (target && (target.tagName === 'TEXTAREA' || target.closest('button, a, [role="tab"]'))) {
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (resultOverlay.classList.contains('active')) {
        hideResult();
      } else if (isEncryptTab()) {
        handleEncrypt();
      } else {
        handleDecrypt();
      }
    }
  }

  // --- App Initialization ---
  document.addEventListener('DOMContentLoaded', init);

})();