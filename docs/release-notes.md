# Pi Desktop 0.5.0 — upstream update

This update brings [Pi Web 0.25.0](https://github.com/agegr/pi-web/releases/tag/v0.25.0) and its matching [Pi SDK 1.11.0](https://github.com/earendil-works/pi/releases/tag/v1.11.0) to Pi Desktop. Check [GitHub Releases](https://github.com/hydropump5/pi-desktop/releases) for published installers. If 0.5.0 is not listed, use [0.4.0](https://github.com/hydropump5/pi-desktop/releases/tag/v0.4.0) or [run from source](../README.md#develop-against-the-pinned-version).

## Highlights

- **Safer startup.** Pi Web refreshes both copies of its Next.js preview secrets on launch. If it cannot update either file, it stops rather than starting with stale credentials. The extracted runtime directory must be writable.
- **Subagent commands.** Pi Web keeps private server settings, including its login password, out of subagent shell environments.
- **Long sessions.** Search earlier messages, collapse long tool output and recover a new session’s unsent draft after refreshing.
- **Dependency fix.** The SDK now uses minimatch 11.0.13, resolving the [minimatch advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w) reported for 0.4.0.

To check for the update from 0.4.0 after publication, open **Settings → Updates → Check for updates**. Installation is manual.

## Installer names

| Platform | Expected file |
|---|---|
| Windows x64 (requires WebView2) | `Pi-Desktop_0.5.0_windows-x64-setup.exe` |
| macOS Apple Silicon | `Pi-Desktop_0.5.0_macos-arm64.dmg` |
| Linux x64 | `Pi-Desktop_0.5.0_linux-x64.AppImage` |

Download the file for your platform from the published release. Compare its SHA-256 digest with the entry in `SHA256SUMS.txt` before installing. See the [installation guide](../README.md#install-a-preview) for verification commands and platform instructions. Intel Macs are not supported.

## Before you try it

- Preview builds are not publisher-signed or notarized. If your OS blocks a build, do not disable system protections.
- If you're upgrading, finish active work, back up `~/.pi/agent` and quit Pi Desktop, including any tray instance, before installing.
- The default profile is shared with the Pi CLI. The agent and terminal run with your account's permissions. Use trusted projects and extensions; prompts and files may be sent to your configured provider.
- Choose **Hide to tray** to keep work running. Closing the window or quitting stops the server. Finish active tasks before changing versions.
- Browser sign-in, downloads, terminal shortcuts and tray behavior still need testing across platforms. This preview does not provide automatic installation or rollback.

## Components and known issues

Bundled Node.js remains at **24.24.0**. Two [npm security advisories](../packaging/findings/security.json) remain open in the pinned Pi Web and SDK dependencies:

- High: [parse5 7.3.0](https://github.com/advisories/GHSA-wp8c-jm64-5g84)
- Moderate: [semver 7.8.5](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)

**Third-party notices:** We could not locate original copyright notices for `client-only` 0.0.1 (MIT), `proxy-agent-negotiate` 1.1.0 (MIT) or `@npmcli/agent` 4.0.2 (ISC). The [credits](../packaging/licenses/credits.txt) include their license terms and attributions. The [licensing record](../packaging/findings/licensing.json) links to the upstream requests. Installer distribution remains subject to security and redistribution review.

## Support

See [troubleshooting](../README.md#troubleshooting-and-support) for startup problems, [contributing](../CONTRIBUTING.md) for bug reports and [security reporting](../SECURITY.md) for sensitive issues.
