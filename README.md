# Pi Desktop

Pi Desktop is an independent desktop wrapper for Pi Web and the Pi coding agent. It is not affiliated with or endorsed by their maintainers.

A Tauri 2 desktop window for [Pi Web](https://github.com/agegr/pi-web). The Rust shell owns the window and supervises a local Node.js server. Pi Web supplies the React UI, Next.js APIs, terminal and Pi SDK. No fork or separate Pi CLI install is required.

**Release targets:** Windows x64 (per-user NSIS installer), macOS Apple Silicon (DMG) and Linux x64 (AppImage). Intel Macs are not supported. Distributions include Node, npm/npx, Pi Web and its SDK. Users do not need a source checkout, system Node or Pi CLI. Windows still requires WebView2; project tools such as Git and model providers are separate.

**Updates:** If you use 0.5.0 or earlier, [upgrade manually](#install-a-preview). Starting with 0.6.0, installed Windows x64 builds can download and verify a newer signed update in **Settings → Updates**. macOS and Linux upgrades remain manual. See [Desktop controls](#desktop-controls).

[Install](#install-a-preview) · [Run from source](#develop-against-the-pinned-version) · [Release notes](docs/release-notes.md) · [Contribute](CONTRIBUTING.md)

![Pi Web's first-run workspace with options to start a project or open a folder](docs/screenshots/workspace.png)

*Pi Web's first-run view with an empty profile. Choose a project, then configure a model provider. The desktop wrapper adds its own settings, tray controls and server lifecycle management.*

## Install a preview

Use the [latest published release](https://github.com/hydropump5/pi-desktop/releases/latest) for installers. If there is no release for your platform, [run from source](#develop-against-the-pinned-version). CI artifacts are test builds, not published releases.

Before a manual upgrade, finish active work, back up your Pi profile securely and quit the app, including the tray instance. Choose the asset for your OS and CPU. If the release provides `SHA256SUMS.txt`, compare the downloaded file's SHA-256 with its entry using `Get-FileHash` (PowerShell), `shasum -a 256` (macOS) or `sha256sum` (Linux). Stop on a mismatch. A matching checksum alone does not verify publisher identity.

| Platform | Installation |
|---|---|
| Windows x64 | Run the per-user `-setup.exe` installer. The `.exe.sig`, when present, is an updater signature, not an installer. WebView2 setup may need internet access. |
| macOS Apple Silicon | Open the `.dmg` and drag **Pi Desktop** into Applications. Intel Macs are not supported. |
| Linux x64 | Download the `.AppImage`, [mark it executable and launch it](#run-a-linux-appimage). |

Preview builds are not publisher-signed or notarized. If your OS blocks a build, do not disable system protections. Use a trusted source build or wait for a signed release. Model provider access, credentials and local models are not included.

## Local data and network access

**The agent and terminal can read and change files and run commands as your user.** Only open trusted projects and load trusted extensions. Don't run as administrator. A separate `PI_CODING_AGENT_DIR` isolates profile data, not filesystem or terminal access.

- Pi Web normally shares sessions, settings, extensions and provider credentials in `~/.pi/agent` with the Pi CLI. Treat that directory as sensitive. A local desktop window does not mean model requests stay on your machine: configured providers may receive prompts, file contents and tool results.
- The desktop server listens on loopback. Extensions, terminal commands and provider integrations can still make network requests. Manual or opted-in automatic update checks contact GitHub without an account token. External links open in your browser after confirmation or a remembered decision.
- Never post raw logs, screenshots of real sessions or credentials. For suspected vulnerabilities, see [SECURITY.md](SECURITY.md).

## Troubleshooting and support

- **Launching again only focuses the window:** Quit the tray instance before switching between installed and development builds.
- **Startup fails:** Check that port `30142` is not already in use. Identify the owner before stopping anything. Use **Open log folder** when available, or inspect the launch terminal in development. For extraction failures see [runtime storage and maintenance](packaging/README.md).
- **Update check fails:** Verify network access and whether a public release exists for your platform. An error is not confirmation that you're up to date.
- **Update interrupted:** Reopen Pi Desktop and check **Settings → About**. If the previous version is still installed, check for updates again or use the [manual installer](#install-a-preview). Do not run a download that failed verification.
- **Other problems:** Check [existing issues](https://github.com/hydropump5/pi-desktop/issues) and follow the [reporting and contribution guide](CONTRIBUTING.md). Browser OAuth, downloads and terminal shortcuts still need platform-specific testing.

## Build a distribution

On the matching Windows, Mac or Linux host with the development prerequisites below:

```sh
npm ci
npm run build
npm run runtime:smoke
```

Outputs are under `src-tauri/target/release/bundle/`: Windows `nsis/*-setup.exe`, macOS `macos/Pi Desktop.app` and `dmg/*.dmg`, Linux `appimage/*.AppImage`. Do not distribute the bare Rust executable. These preview builds are not publisher-signed/notarized. For workflow build artifacts, use **Actions → Build desktop distributions → Run workflow** and select the platform. See [Distribution and upgrades](packaging/README.md).

**Release automation:** Regular pushes, merges and version changes never start distribution builds. A new annotated `vX.Y.Z` tag on the current `main` commit must pass the security gate before the three builds can stage a **draft** for review. See the [public stable release sequence](packaging/README.md#public-stable-release-sequence) for the version PR, three-platform rehearsal, tag checks and manual publication procedure.

### Run a Linux AppImage

Use the published AppImage or, for testing, unzip the `linux-x64` workflow artifact. In the folder containing the AppImage, run:

```sh
chmod +x ./*.AppImage
./*.AppImage
```

These commands assume a single AppImage in the folder. See [Linux build and runtime notes](packaging/README.md#linux-appimage) for dependencies and the no-FUSE option.

## Develop against the pinned version

Install Node.js 24, npm, stable Rust and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/). Windows needs WebView2 and the MSVC C++ build tools. On macOS install Xcode command line tools. On Ubuntu 22.04 x64, review and run `bash packaging/linux-deps.sh`.

```sh
git clone https://github.com/hydropump5/pi-desktop.git
cd pi-desktop
npm ci
npm run dev
```

`npm run dev` uses `@agegr/pi-web@0.25.0` (Pi SDK 1.11.0) from the lockfile. The first Rust compile can take a few minutes. Quit the app (including the tray) to stop the server. Relaunch to switch modes; a second instance just focuses the first window.

**Working on Pi Desktop from Pi Desktop:** `npm run dev` and `npm run dev:local` disable Tauri's file watcher so Rust edits do not restart the host and interrupt active agents. Quit and relaunch when ready to test a rebuild. For automatic restarts, use `npm run dev:watch` or `npm run dev:local:watch` only when no work depends on the running dev instance.

Pi Web normally shares `~/.pi/agent` with the CLI, including sessions, provider logins, settings and extensions. To experiment with a clean profile, set `PI_CODING_AGENT_DIR` to an absolute scratch directory before launching. Only open trusted projects and run trusted extensions: the agent can run commands as your user.

## Desktop controls

| About and offline licenses | Manual and optional startup checks |
|---|---|
| ![About panel with component versions and offline license links](docs/screenshots/about.png) | ![Updates panel before the first check, with startup checks off](docs/screenshots/updates.png) |

*Settings previews rendered in light and dark modes with example Windows build information. Version numbers are illustrative.*

- Open the bottom-right **Pi Desktop** gear, press **Ctrl+,** (**Cmd+,** on macOS), or choose **Pi Desktop Settings…** in the tray. **About** shows the app version, platform, repository and packaged component versions. Close with **Done** or **Esc**.
- **Updates → Check for updates** checks GitHub's latest public release for a newer installer matching your OS and CPU. Checks are anonymous. Optional startup checks are off by default and run at most once every six hours. A failed check does not mean you are up to date. Use **Release notes and installers ↗** to [open GitHub](https://github.com/hydropump5/pi-desktop/releases/latest). Do not downgrade.
- **Download update** is available for eligible signed releases on installed Windows x64 builds. You can cancel the download or discard it after verification. **Later** keeps it in memory until you quit. Checking never downloads an installer.
- **Install and restart…** opens a separate Windows confirmation dialog. Finish agents and background work, close all terminals (including detached ones), save drafts and back up your profile first. **Check for active work** is a snapshot, not a guarantee. Pi Desktop checks again before stopping the local server. If the update cannot proceed, address the reported issue and retry.
- Window size, position and maximized state are restored automatically. Hidden and minimized states are not restored.
- Use the Pi Desktop tray menu (right-click on Windows, menu bar on macOS, AppIndicator on supported Linux desktops). **Hide to tray** keeps the server running. **Minimize to tray** is optional and remembered between launches. Use **Show Pi Desktop**, left-click the Windows icon, or launch again to restore.
- Closing the window or choosing **Quit Pi Desktop** stops the server. Hide instead if an agent is still working.
- External HTTP(S) links ask for confirmation. Check **Remember this choice** and select **Open** to always use your default browser for that site, or **Cancel** to ignore its links. Leave the box unchecked for a one-time decision.
- Choices persist across restarts for that exact origin (scheme, hostname and port), not its subdomains. Only the origin and decision are saved in `external-links.json` in the app config directory. Choose **Forget external link choices** in the tray menu to ask again for all sites. Non-web schemes and credential-bearing URLs remain blocked.
- **Open log folder** shows `desktop.log` with UTC lifecycle events and startup failures. It rotates at 128 KiB. Full Node output stays in the launch terminal, not the desktop log.

## Project direction

The focus is reliable local startup, safe shutdown and a consistent desktop experience across the three supported targets. Pi Web and the Pi SDK stay paired with their upstream versions rather than maintaining a separate desktop fork.

## Experiment with upstream source

Use a separate sibling checkout. These setup commands are only needed once, from `pi-desktop/`:

```sh
git clone https://github.com/agegr/pi-web.git ../pi-web
git -C ../pi-web switch -c dev
npm --prefix ../pi-web ci
npm run dev:local
```

`dev:local` starts `next dev` inside `../pi-web` with hot reload. Do not run a second Next server or `next build` in that checkout at the same time. The first page may take longer to compile. Next dev may regenerate its own block in the checkout's `AGENTS.md`.

For a different source directory, set `PI_DESKTOP_SOURCE` before `npm run dev:local`. Relative paths resolve from `pi-desktop/`. The pinned command ignores this variable. Only select a trusted checkout: the app runs its server code locally. Experimental commits in the sibling checkout are **not** included in this repo or pushed to GitHub by Pi Desktop.

## How it works

- `src-tauri/src/` creates a single native window, restricts navigation and starts `runtime/server.cjs`. Development uses Node on `PATH`; release builds launch the packaged Node by absolute path. Windows uses a kill-on-close Job Object; Unix uses a dedicated process group.
- The server binds to `127.0.0.1:30142`, separate from upstream's default `30141`. A fixed origin preserves WebView storage. If occupied, startup fails instead of connecting to another server. Check the launching terminal for errors.
- The supervisor sets a fresh password per launch, waits for the child to report readiness, and signs in through Pi Web's `/api/web-auth`. The private stdout pipe carries a session token or a fixed startup error code. The WebView gets an HTTP-only cookie, not the password. There are no remote Tauri capabilities or custom native commands.
- The app disables remote access and browser auto-launch. Browser-based OAuth, file downloads and terminal keyboard shortcuts still need desktop-specific testing. Both modes use the same WebView profile.
- The installer ships a compressed runtime. On first launch Rust verifies its SHA-256 against the compiled digest and extracts it into per-user storage. Pi Web can rotate Next preview secrets without modifying the installation.

## Checks

```sh
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

By default the Node suite starts the real pinned server on a temporary loopback port with an isolated Pi profile and does not make model calls. To opt into the live check, run this from PowerShell with a loaded LM Studio model on `127.0.0.1:1234`:

```powershell
$env:PI_DESKTOP_TEST_MODEL = '<loaded instance ID>'
try { npm test } finally { Remove-Item Env:PI_DESKTOP_TEST_MODEL }
```

This uses a temporary test extension to check command discovery, runs a Node calculation via the terminal API, and sends a short tools-disabled prompt to the selected local model using a temporary profile.

Pull requests to `main` run Linux checks and a [read-only security audit](packaging/SECURITY.md). **Actions → Desktop checks → Run workflow** runs the checks and a debug build on Windows, macOS and Linux on demand. It does not test the graphical session.

Manual smoke test: open both modes separately, verify the session list appears without a password prompt, confirm a second launch focuses the first window, and check closing the last window frees port 30142. Before public distribution, test install, upgrade, uninstall, a live agent turn, terminal and OAuth on all three platforms.

To test update discovery offline, set `PI_DESKTOP_TEST_UPDATES=1` before `npm run dev`. This uses `tests/fixtures/latest.json` and separate preferences. Unset the variable and restart to test GitHub. Packaged builds ignore this flag.

## License

Pi Desktop is available under the [MIT License](LICENSE). Third-party components and assets retain their own terms. Open **Settings → About → Legal** for the project license and source credits. Packaged builds also include searchable third-party notices, available offline. See the [redistribution checklist](packaging/LICENSING.md).

Pi Web is a separate [MIT-licensed project by agegr](https://github.com/agegr/pi-web/blob/main/LICENSE). This repo depends on its published package rather than vendoring its sources.
