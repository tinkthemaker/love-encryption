# File encryption

Lock a photo or document the same way you lock a message: same passphrase, same two tabs, nothing leaves the device.

## What it does

**Use a file** on the Encrypt tab swaps the message box for the chosen file. Encrypting gives you `secret.cipher` to save or share. **Use a file** on the Decrypt tab takes that file and gives back the original with its original name.

Not included: several files at once, a preview of decrypted photos, sending through a link or QR code, and streaming for very large files.

## Approaches considered

1. **A binary file (chosen).** Adds under 300 bytes to a typical file and works with any size up to the limit. The recipient has to save the file and pick it in the app.
2. **The text armor messages use.** Would paste into any chat, but base64 on base64 grows the file by about 78%, and messengers cut off text that long.
3. **A third "Files" tab.** Clearer on its own, but it repeats the passphrase and action steps, and people would have to learn that decrypting lives in two places.

## Format, version 1

Integers are big-endian.

| Offset | Bytes | Content |
|---|---|---|
| 0 | 7 | `CIPHERF` |
| 7 | 1 | Format version, `1` |
| 8 | 4 | PBKDF2-SHA256 iterations |
| 12 | 16 | Salt |
| 28 | 12 | AES-GCM IV |
| 40 | rest | AES-256-GCM ciphertext with its 16-byte tag |

The 40 header bytes are passed to AES-GCM as additional data, so changing any of them makes decryption fail. The plaintext is a 4-byte length, that many bytes of JSON `{"name", "type"}`, then the file.

The format version is separate from the app version. Raise it only when this layout changes.

## Security notes

- The name and type are encrypted. The approximate size isn't hidden, and the first bytes identify the file as Cipher's.
- Iteration counts outside 100,000 to 5,000,000 are refused before any key derivation, as for messages.
- A decrypted name is untrusted. Paths, control characters and text-direction overrides are removed, and it's only ever shown with `textContent`.
- Only image, audio, video, PDF and plain text types are kept. Everything else, HTML and SVG included, is saved as a generic download so it can't open as a page on this site's origin.
- A wrong passphrase and a damaged file look the same to AES-GCM, so the error mentions both.

## Limit

100 MB. WebCrypto encrypts in one call, so the file is in memory several times over. The limit is `MAX_FILE_BYTES` in `crypto.js`.
