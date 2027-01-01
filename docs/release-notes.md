# Pi Desktop 0.6.0 — Signed updates for Windows

**Upgrading from 0.5.0 or earlier?** Install 0.6.0 manually from [GitHub Releases](https://github.com/hydropump5/pi-desktop/releases) once it is published. Older versions can check for updates but cannot install them. After this upgrade, Windows x64 users can download and install future signed releases from **Settings → Updates**. macOS and Linux upgrades remain manual.

## How Windows updates work

1. Choose **Check for updates**. Checking contacts GitHub anonymously and never downloads an installer. Optional startup checks are off by default.
2. Choose **Download update** to start a transfer. You can cancel it. Pi Desktop checks the installer against the release digest and verifies its signature and signed version with the built-in public key.
3. Choose **Later** to keep the verified download in memory until you quit, or discard it. There is no background installation.
4. Before restarting, finish agents and background work, close all terminals (including detached ones), save drafts and back up your Pi profile. **Check for active work** reports a snapshot and cannot detect every unsaved change.
5. Choose **Install and restart…** and confirm in the Windows dialog. Pi Desktop rechecks the release and active work before stopping the local server. If work is detected or the check cannot complete, resolve the issue and retry.

If installation is interrupted, reopen Pi Desktop and check **Settings → About**. If needed, use the official installer. There is no automatic rollback or silent retry.

## Manual installation

Finish work, back up `~/.pi/agent` (or your configured profile) and quit Pi Desktop, including the tray instance. Compare the installer’s SHA-256 with `SHA256SUMS.txt`. See the [installation guide](../README.md#install-a-preview) for verification commands and platform instructions.

| Platform | Installer |
|---|---|
| Windows x64 (requires WebView2) | `Pi-Desktop_0.6.0_windows-x64-setup.exe` |
| macOS Apple Silicon | `Pi-Desktop_0.6.0_macos-arm64.dmg` |
| Linux x64 | `Pi-Desktop_0.6.0_linux-x64.AppImage` |

The Windows `.exe.sig` is a detached updater signature, not a second installer or a Windows publisher signature. Preview builds are not publisher-signed or notarized. Do not disable OS protections to run them. Intel Macs are not supported.

## Components and known issues

The bundled runtime is unchanged: [Pi Web 0.25.0](https://github.com/agegr/pi-web/releases/tag/v0.25.0), [Pi SDK 1.11.0](https://github.com/earendil-works/pi/releases/tag/v1.11.0) and Node.js 24.24.0. Linux dependency updates address four RustSec advisories in `zbus` and `zvariant`. Three Rust dependency maintenance warnings remain.

Five [npm security advisories](../packaging/findings/security.json) remain open in the pinned upstream dependencies:

- High: [parse5 7.3.0](https://github.com/advisories/GHSA-wp8c-jm64-5g84)
- Moderate: [semver 7.8.5](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)
- Moderate: minimatch 11.0.13 ([GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr), [GHSA-69rp-mmxg-f33g](https://github.com/advisories/GHSA-69rp-mmxg-f33g), [GHSA-x3pc-7mcg-p4r2](https://github.com/advisories/GHSA-x3pc-7mcg-p4r2))

**Third-party notices:** We could not locate original copyright notices for `client-only` 0.0.1 (MIT), `proxy-agent-negotiate` 1.1.0 (MIT) or `@npmcli/agent` 4.0.2 (ISC). The [credits](../packaging/licenses/credits.txt) include their license terms and attributions. The [licensing record](../packaging/findings/licensing.json) links to the upstream requests. Installer distribution remains subject to security and redistribution review.

## Support

See [troubleshooting](../README.md#troubleshooting-and-support) for startup problems, [contributing](../CONTRIBUTING.md) for bug reports and [security reporting](../SECURITY.md) for sensitive issues.
