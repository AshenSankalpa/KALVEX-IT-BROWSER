# KALVEX-IT-BROWSER
web browser for customers

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+Shift+K | Leave or return to full-screen kiosk mode |
| Ctrl+Shift+H | Reset this terminal's hardware setup (asks first) |
| Ctrl+Shift+P | Print dialog |
| Ctrl+M | Minimize |
| Ctrl+Q | Quit |

Escape and F11 go to the POS page.

## Printing

- A receipt or ticket prints as one page as long as its content, so it is cut once.
- A4 is used only when the printer's Windows driver is set to a sheet size.
- 80mm report screens print on the cashier printer. A4 reports open the print dialog.
- Network (LAN) printers are reached over raw TCP, local network addresses only.

## A4 printer and saved login

- Name the A4 printer `A4Printer` in Windows, as with `CashierPrinter` and `KitchenPrinter`. Nothing is renamed by the app.
- A4 documents and reports go to it, or to another sheet printer chosen on the POS Hardware Setup page.
- Without it, documents print as before and A4 reports open the print dialog. 80mm reports always use the cashier printer.
- "Remember password" keeps a username and password, encrypted for the Windows account. The PIN is never stored.

Page API: `printPageToPrinter(name, landscape)`, `saveLogin({ username, password })`, `getSavedLogin()`, `clearSavedLogin()`.

Electron tests: `npm run test:electron`.

## Customer display

- Turn on Settings > Dual Screen Mode on the POS, then press "Customer Display".
- It opens full screen on the screen the cashier window is not on. Customers can tap it; focus stays with the cashier.
- With one screen it stays hidden, and appears when a second is connected.
- For a touch screen, map touch to the right monitor in Windows "Tablet PC Settings".

## Promo media from this computer

The POS page can have a PNG, JPG, WEBP, MP4 or WebM file picked from this
computer, played on the customer display without using internet data. The file
is not copied: keep it where it is.

| Page API | Returns |
|---|---|
| `getPromoMedia()` | `{ success, media: { url, type, name, size } or null, missing }` |
| `pickPromoMedia()` | the same, or `{ success: false, canceled: true }` / `{ success: false, error }` |
| `clearPromoMedia()` | `{ success }` |

`url` is `kalvex-media://promo/<id>`. It answers 404 if the file is gone.

## Security and recovery

- Printing, cash drawer and other terminal commands answer only the POS site.
- The installed app has no developer tools and will not start with remote debugging.
- Crashes, hangs and locks are noted in `%APPDATA%\virel-pos\app-events.log`.
- If the POS cannot save the till, the app copies its browser data to
  `%APPDATA%\virel-pos-recovery\` (the newest 3 are kept, and they contain the
  sign-in of this terminal). It never deletes or replaces the live data. To use a
  copy, close the app and have support restore the folders.
- Optional idle lock: in `%APPDATA%\virel-pos\terminal-security.json` set
  `"idleLockMinutes"` to 1-240 and restart. Windows then locks after that long
  without input. It is `0` (off) by default, and only protects the till if the
  Windows account has a password.

## Building a release

Set the version in `package.json`, then build from a short path such as
`C:\b\app` (the installer tool fails on paths over 260 characters):

```
npm ci
npm test
npm run build
```

Upload the `.exe`, `.exe.blockmap` and `latest.yml` from `dist/` to the GitHub release.

The build deletes everything else in `dist/`; use `npm run build:debug` to keep it.
Installed apps look for newer versions there and ask the cashier before downloading
or restarting.
