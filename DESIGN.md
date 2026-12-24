# Design philosophy

This document describes the look and feel of Cipher as of the v8 "ditherfield" redesign. It covers the interface only. Crypto and security design live in `README.md` and `SECURITY.md`.

References point at selectors and function names rather than line numbers, so they survive edits. Where I'm inferring intent the code doesn't state, I say "my read".

## What it should feel like

A private note passed across a table at dusk. The page is near-black ink, and behind it a dithered landscape glows at the horizon: ridgelines, a sun or moon, a sky drawn in ordered-dither dots. The chrome floating over it is calm and exact, closer to a well-made productivity tool than to a toy. The fun lives in the field, which answers what you do: a ripple under each keystroke, a bloom when a message seals, a glitch in coral when something goes wrong.

The tone is still a little technical (monospace for secrets, a version pill, a pixel lock in the header) and a little tender ("Dedicated to B." in the footer). `README.md` says the app is inspired by Pearl Jam's *Given to Fly*. My read: the horizon and the sun-to-moon swap are the closest the UI gets to that, and nothing in the copy quotes it.

## Principles

### 1. Two moods, one accent at a time

Encrypt is dusk: rose `--accent` `#ff5d8f` over a warm sky. Decrypt is tide: periwinkle `#7c8cff` over a cool night with stars. `app.js` sets `html[data-mode]` when the tab changes, and every accent-derived token (`--accent`, `--highlight`, `--mid`, `--deep`) is registered with `@property`, so the whole page glides between moods over `--dur-mode` (700ms) instead of snapping. The canvas fades its palette over the same 700ms (`MODE_MS` in `dither-bg.js`).

Within a mood the accent is spent on the next thing to do: the tab indicator, the action button, the primary modal button, the focus ring, the progress thread. Everything else is neutral.

### 2. Ordered dither is the accent language

`dither-bg.js` draws the scene as a Bayer 8×8 ordered dither. Each cell is either an opaque palette color or transparent ink, with no alpha blending or blur. The chrome borrows that texture through `--dither` (a 2×2 checker) on the tab indicator, the action button's edge, the strength meter and the footer line. My read: this keeps the field and the UI speaking one visual language, so the cards feel cut out of the scene rather than pasted on top of it.

### 3. The field reacts, the chrome stays still

Surfaces are near-opaque (`--surface-0`, `--surface-1` at 0.92 to 0.94 alpha) so the field only peeks at their edges and never sits behind text you're reading. Interaction feedback goes to the canvas through `window.DitherField.pulse(kind, x, y)`:

| Pulse | Trigger | Effect |
|---|---|---|
| `key` | Typing in a field | Small ring centered on that field, throttled to one per 90ms |
| `busy` | PBKDF2 running | A scan band sweeps the terrain and the dither shimmers while `html[data-busy]` is set |
| `done` | Encrypt or decrypt succeeds | Large bloom from the action button |
| `error` | Wrong passphrase, bad paste | Coral glitch bands across the scene |
| `mode` | Tab switch | Wave from the tab, plus the palette crossfade |

Every pulse is wrapped in `try` and is cosmetic only. If the canvas has no 2D context, `DitherField` is a no-op and the app works the same.

### 4. Each step flows into the next

The page reads top to bottom as one sequence: passphrase, message, action, result. A vertical thread (`.thread`, `.t1` and friends) runs down the left edge and fills as each step is satisfied, driven by `:has()` rules on `main` (for example `main:has(#pass:not(:placeholder-shown))`). The result modal opens as a circle growing out of the button you pressed (`clip-path` from `--ox`/`--oy`, set in `showResult()`). When an error lands, `main:has(.status.danger.visible) .compose` tints the compose card coral, and `needs(el, msg)` focuses the field that needs fixing, so the fix is always one tap away.

### 5. Make secrets legible and mistakes cheap

Passphrases and messages are set in `--font-mono` at 16px, so characters are unambiguous and iOS doesn't zoom on focus. The passphrase has a 44px show/hide toggle. "Clear all" asks twice and pulses on the second tap (`.btn-subtle.confirm`, the `arm` keyframes). Decrypted text is cleared from the DOM when the modal closes.

### 6. Phone first, thumb sized

`main` is a 520px column (580px with the thread gutter at 900px and up). Touch targets are 44 to 52px. Safe-area insets are honored. On phones the landscape stays visible through a sky window above the cards, and the mode switch docks to the bottom where a thumb reaches it. The installed app's `theme-color` and manifest colors match `--ink` (`#07070a`), so the status bar and splash screen blend into the page.

### 7. Speak like a person who knows B

Copy refers to "B" and "the passphrase you and B agreed on" rather than "the recipient" and "the key". Errors say what to do next. See the voice section.

## Color

Tokens live in `:root` at the top of `style.css`. Contrast ratios are my own WCAG calculations, against `--ink` and against the lightest surface, `--surface-3`.

| Token | Encrypt (dusk) | Decrypt (tide) | Use |
|---|---|---|---|
| `--accent` | `#ff5d8f` (6.9 / 5.5) | `#7c8cff` (6.8 / 5.3) | Primary action, focus, indicator, thread |
| `--highlight` | `#ffb38a` | `#7fe7ff` | Brightest dither band, sun or moon rim |
| `--mid` | `#b02e6c` | `#3b44d8` | Mid dither band, far ridges |
| `--deep` | `#2a0d24` | `#0b1433` | Darkest tint before ink |
| `--accent-soft` / `-glow` / `-line` | 16% / 38% / 55% mixes of `--accent` | same | Halos, colored shadows, hairlines |

Mode-independent tokens:

| Token | Value | Use |
|---|---|---|
| `--ink` | `#07070a` | Page base, `--on-accent`, manifest and `theme-color` |
| `--surface-0` … `--surface-3` | translucent ink to `#21212d` | Cards, inputs, hover fills |
| `--border`, `--border-strong`, `--hairline-top` | white at 0.09, 0.18, 0.07 | Edges |
| `--text` | `#f7f8f8` (18.9 / 15.0) | Primary text |
| `--muted` | `#9aa0ab` (7.7 / 6.1) | Labels, secondary copy |
| `--dim` | `#868b96` (5.9 / 4.7) | Placeholders, counters, footer |
| `--mint` | `#5ef2b0` | Strong meter, "Copied" fill |
| `--amber` | `#ffc861` | Medium meter |
| `--coral` | `#ff6b5a` | Weak meter, errors, the error glitch |

`--accent-soft`, `--accent-glow` and `--accent-line` use `color-mix()` where supported, with rgba fallbacks per mode. Some glow and shadow literals stay next to the rules that use them (the "Copied" glow, inset highlights). My read: they're one-off lighting, and promoting each to a token would make `:root` harder to scan.

**Dark only.** The page declares `color-scheme: dark` and has no light theme. The dither scene only works on a dark base. Adaptive hooks: `prefers-contrast: more` lifts borders and muted text, drops backdrop blur and swaps dither textures for flat fills. `forced-colors: active` gives the tab indicator a real border. The QR panel stays white because scanners need dark modules on a light field.

## Typography

| Role | Stack |
|---|---|
| UI (`--font-ui`) | `-apple-system, BlinkMacSystemFont, 'Segoe UI Variable', 'Segoe UI', 'Inter', Roboto, Helvetica, Arial, sans-serif` |
| Mono (`--font-mono`) | `ui-monospace, 'SF Mono', 'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace` |

No web fonts load, so the app works offline and renders in the platform's own face. Body is 16px. Labels, tabs, counters and the footer sit at 11 to 12px. Controls and labels are compact and tracked; anything you read as a sentence (status, hints, the modal explainer) is sentence case at 13px or more.

## Motion

Durations are tokens: `--dur-1` 140ms for color, `--dur-2` 260ms for most state changes, `--dur-3` 520ms for layout and reveals, `--dur-mode` 700ms for the mood swap. Two curves: `--ease-out` for settling and `--ease-spring` (a `linear()` spring where supported) for things that should feel springy, like the tab labels and buttons. Panels slide 20px in the direction of the tab you chose. The inactive panel is `visibility: hidden` after its fade, so it can't be tabbed into.

Under `prefers-reduced-motion: reduce`, CSS animations stop and transitions drop to 0.01ms. The canvas stops its animation loop and renders one static frame, re-rendering after scroll or resize ends.

## Components

**Mode switch.** A two-tab segmented control with a dithered indicator that slides between tabs on `--dur-3`. It docks to the bottom on phones.

**Action button.** Full width, accent fill, 52px. While PBKDF2 runs it shows a marching dither edge (`march`, `busy-glow`) and the field brightens.

**Buttons in the modal.** Copy is the one accent-filled button. Link, Share and Reply are neutral `.btn`. QR is a quiet text button labeled "QR (in person)". Any `.result-footer .btn.copied` turns mint for two seconds, hover included.

**Strength meter.** A dithered bar plus a word. `--p` (fill) and `--c` (color) are animatable `@property` values, so the bar slides and recolors: Weak is coral, Medium amber, Strong mint. The word is always printed, so color is never the only signal. Screen readers get `aria-valuemin` 0, `aria-valuemax` 3, `aria-valuenow` 0 to 3 and the word as `aria-valuetext`.

**File chip.** Stands in for the textarea once a file is chosen (`.file-chip`), at the same height so the action button stays put. Shows the name, size and a Remove link. The result modal reuses it with Save and Share in place of Copy, Link and QR.

**Status line.** One `role="status"` line under the form. Errors turn it coral and tint the compose card. It clears as soon as you edit the field it complained about.

**Result modal.** A circle reveal from the button you pressed. The text is auto-copied and pre-selected. Tab stays inside it, Escape closes it, and focus returns to the button that opened it.

**Enter-key hint.** Shown on hover or focus for keyboard users. Hidden on coarse touch pointers, where there's no Enter-to-send.

## Voice of the UI copy

Short, second person, specific about who B is.

- Missing input: "Type the passphrase you and B agreed on first"
- Bad paste: "That doesn’t look like a CIPHER message. Check the BEGIN/END markers"
- Wrong passphrase: "Couldn’t decrypt. Double-check the passphrase and try again"
- Generate: "Fresh passphrase generated. Share it with B on a call, then hide it"

Status lines use sentence case and curly apostrophes, and skip em-dashes. Progress reads "Encrypting…" then "Encrypted". Errors name the fix and don't blame the person, and the raw error goes to `console.error`. The self-test is the exception, because it's a diagnostic. Button labels are single words (Copy, Link, Share, Reply, Close). Placeholders end in a real ellipsis character.

## Guardrails for future changes

**Do**

- Derive any new accent use from `--accent` and friends, so it follows the mood swap for free. Status color comes from `--mint`, `--amber` and `--coral`.
- Keep one accent-filled primary action per view or modal.
- Put text on an accent fill in `--on-accent`.
- Send new interaction feedback to the field with `DitherField.pulse()` before adding motion to the chrome.
- Keep anything that animates on the duration and easing tokens, so reduced motion covers it.
- Set inputs and secrets in `--font-mono` at 16px or larger, and keep touch targets at 44px or taller.
- Keep the CSP clean: no `style=""` attributes, `<style>` blocks or inline scripts. Dynamic values go through `el.style.setProperty`.
- Pair every color signal with a word or icon.
- Test at 360px wide, in landscape on a phone, and with reduced motion on.

**Don't**

- Add a third mood or a second accent within a mood.
- Add alpha blending or blur to the canvas. The scene's character comes from every cell being fully on or off.
- Let the field show through behind body text. Raise surface opacity before lowering it.
- Add web fonts or any network asset. The app has to work offline.
- Add a light theme piecemeal. It would need its own palettes for the canvas, not only new tokens.
- Use `innerHTML` for anything but trusted static strings.

## Known inconsistencies

Left for the owner to decide.

- **Low-contrast boundaries.** `--border` is white at 9% alpha, well under the 3:1 usually wanted for UI boundaries. Focus rings and `prefers-contrast: more` compensate, but the default state relies on fill difference.
- **Small type.** A dozen or so declarations sit at 11 to 12px.
- **Brand mismatch.** The wordmark is a pixel lock while the installed icons are hearts (`heart-192.png`, `heart-512.png`).
