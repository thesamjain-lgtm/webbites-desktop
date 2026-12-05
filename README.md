# Web Bites for Business – Windows app

The Windows app of Web Bites for Business. It opens Web Bites' own website in its own window (owners:
dashboard.webbites.co, staff: roles.webbites.co), so every change to the website reaches it at once – the app itself
changes only rarely. What it adds to the website:

- **Bills and KOTs print straight to the printer** – no print box, a cut after each slip. In Billing → This device, each
  printer is matched to a Windows printer (several on one computer: the bill printer, the kitchen printer …).
- Installs like any program (Start menu and desktop icon), can start with Windows and open full screen.
- Updates itself from this repository's releases.
- USB printers "straight to the printer" and the cash drawer (Web Serial) work too.

Safety: only Web Bites' own addresses (`webbites.co` and `*.webbites.co`, over https) open inside the app; every other
link opens in the computer's own browser. The pages get no access to the computer except the list of printers and
"print this page on that printer" (`preload.js`). Pages run sandboxed with context isolation and no Node.js.

## Files

| File | What it is |
|---|---|
| `main.js` | The app: window, menu, printing, permissions, updates |
| `lib.js` | Its rules (which pages, which links, print options) – tested with plain Node |
| `preload.js` | What Web Bites' pages may ask of the app |
| `start.html`, `offline.html`, `start.js` | "Who uses this computer?" and "No internet" |
| `build/icon.ico`, `build/icon.png` | The icon |
| `.github/workflows/build.yml` | Builds the installer on GitHub's Windows computers |
| `test/lib.test.js` | `npm test` |

## Making a new version (GitHub)

1. Change `"version"` in `package.json` (e.g. `1.0.0` → `1.0.1`) – every release needs a new version.
2. GitHub → **Actions** → **Build the Windows app** → **Run workflow** → tick **Publish a release** → **Run workflow**.
3. About 10 minutes later the release is under **Releases**, and installed apps update themselves.

Every change pushed to `main` is also built (without a release): the run's **Artifacts** hold the installer to try out.

The download link for the website (Vercel: environment variable `PUBLIC_DESKTOP_URL`, then deploy) is always:

    https://github.com/<owner>/<repository>/releases/latest/download/WebBites-for-Business-Setup.exe

The repository must be **public** for that link and the app's updates to work (it holds no secrets – only this code).

## Signing (removes Windows' "unknown publisher" warning)

Until the installer is signed, Windows SmartScreen shows "Windows protected your PC" on download: click **More info →
Run anyway**. To sign it, Web Bites Services Private Limited buys a **code-signing certificate** (OV or EV) from a
provider such as Sectigo, DigiCert or SSL.com. Since 2023 these are issued on a hardware token or a cloud signing
service, not as a file, so how it plugs in depends on the provider:

- a **.pfx file** (older style, if offered): put it base64-encoded in the repository's Settings → Secrets and variables
  → Actions as `WIN_CSC_LINK`, its password as `WIN_CSC_KEY_PASSWORD` – the workflow already uses them;
- a **cloud signing service** (DigiCert KeyLocker, SSL.com eSigner, Azure Trusted Signing …): one signing step is added
  to the workflow with that provider's details.

## Trying it on a Windows PC (developers)

    npm install
    npm start          # runs the app
    npm test           # the rules
    npm run dist       # builds dist\WebBites-for-Business-Setup.exe
