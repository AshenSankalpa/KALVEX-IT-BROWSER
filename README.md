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

## Building a release

Set the version in `package.json`, then build from a short path such as
`C:\b\app` (the installer tool fails on paths over 260 characters):

```
npm ci
npm test
npm run build -- -c.publish.provider=github -c.publish.owner=AshenSankalpa -c.publish.repo=KALVEX-IT-BROWSER --publish never
```

Upload the `.exe`, `.exe.blockmap` and `latest.yml` from `dist/` to the GitHub release.
