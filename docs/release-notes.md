# Pi Desktop 0.4.0 — first public preview (draft)

Pi Desktop brings Pi Web and the Pi coding agent into a native desktop window. Open a project, connect a model provider and work with your files and terminal without managing a separate server. This is an independent project, not an official Pi release.

**Release status:** The 0.4.0 installers have not been published. You can [run from source](../README.md#develop-against-the-pinned-version) while the preview is being tested.

## Highlights

- **Local workspace.** The desktop app starts an authenticated Pi Web server on loopback and shuts it down when you quit. Packaged builds include Node.js and the agent runtime; a separate Pi CLI installation is not required.
- **Desktop controls.** Restore the last window layout, hide to the tray during an agent task and reopen the existing window instead of starting a second instance. Confirm external links before opening them in your browser.
- **Settings.** Use the bottom-right gear or Ctrl+, (Cmd+, on macOS) to see app and runtime versions. Packaged builds include searchable third-party notices and source credits that work offline.
- **Update discovery.** Check GitHub manually or opt into startup checks. The app looks for a newer public release matching your platform. It never downloads or installs an update on its own.

## Planned downloads

| Platform | Expected file |
|---|---|
| Windows x64 (requires WebView2) | `Pi-Desktop_0.4.0_windows-x64-setup.exe` |
| macOS Apple Silicon | `Pi-Desktop_0.4.0_macos-arm64.dmg` |
| Linux x64 | `Pi-Desktop_0.4.0_linux-x64.AppImage` |

Once published, download the file for your platform from [GitHub Releases](https://github.com/hydropump5/pi-desktop/releases). Compare its SHA-256 digest with the entry in `SHA256SUMS.txt` before installing. See the [installation guide](../README.md#install-a-preview) for verification commands and platform instructions. Intel Macs are not supported.

## Before you try it

- Preview builds are not publisher-signed or notarized. If your OS blocks a build, do not disable system protections.
- If you're upgrading, finish active work, back up `~/.pi/agent` and quit Pi Desktop, including any tray instance, before installing.
- The default profile is shared with the Pi CLI. The agent and terminal run with your account's permissions. Use trusted projects and extensions; prompts and files may be sent to your configured provider.
- Choose **Hide to tray** to keep work running. Closing the window or quitting stops the server. Finish active tasks before changing versions.
- Browser sign-in, downloads, terminal shortcuts and tray behavior still need testing across platforms. This preview does not provide automatic installation or rollback.

## Components and known issues

The preview pins Pi Web **0.23.0**, Pi SDK **1.10.0** and Node.js **24.24.0**. The pinned dependencies have three [open security advisories](../packaging/findings/security.json):

- High: [parse5 7.3.0](https://github.com/advisories/GHSA-wp8c-jm64-5g84)
- Moderate: [semver 7.8.5](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)
- Low: [minimatch 11.0.9](https://github.com/advisories/GHSA-3924-r96c-gp9w)

**Third-party notices:** We could not locate original copyright notices for `client-only` 0.0.1 (MIT), `proxy-agent-negotiate` 1.1.0 (MIT) or `@npmcli/agent` 4.0.2 (ISC). The [credits](../packaging/licenses/credits.txt) include their license terms and attributions. The [licensing record](../packaging/findings/licensing.json) links to the upstream requests. Installer distribution remains subject to security and redistribution review.

## Support

See [troubleshooting](../README.md#troubleshooting-and-support) for startup problems, [contributing](../CONTRIBUTING.md) for bug reports and [security reporting](../SECURITY.md) for sensitive issues.
