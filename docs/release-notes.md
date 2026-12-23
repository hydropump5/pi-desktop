# Pi Desktop — first public preview (draft)

Pi Desktop brings Pi Web and the Pi coding agent into a native desktop window. Open a project, connect a model provider and work with your files and terminal without managing a separate server. This is an independent project, not an official Pi release.

This draft describes the preview source. It does not announce a published installer.

## Highlights

- **Local workspace.** The desktop app starts an authenticated Pi Web server on loopback and shuts it down when you quit. Packaged builds include Node.js and the agent runtime; a separate Pi CLI installation is not required.
- **Desktop controls.** Restore the last window layout, hide to the tray during an agent task and reopen the existing window instead of starting a second instance. Confirm external links before opening them in your browser.
- **Settings.** Use the bottom-right gear or Ctrl+, (Cmd+, on macOS) to see app and runtime versions. Packaged builds include searchable third-party notices and source credits that work offline.
- **Update discovery.** Check GitHub manually or opt into startup checks. The app looks for a newer public release matching your platform. It never downloads or installs an update on its own.

## Before you try it

- Target platforms: Windows x64 (WebView2), macOS Apple Silicon and Linux x64. Intel Macs are not supported. See the [setup and installation guide](../README.md#install-a-preview). Preview builds are not publisher-signed or notarized.
- The default profile is shared with the Pi CLI. Back up `~/.pi/agent` before switching versions. The agent and terminal run with your account's permissions. Use trusted projects and extensions; prompts and files may be sent to your configured provider.
- Choose **Hide to tray** to keep work running. Closing the window or quitting stops the server. Finish active tasks before changing versions.
- Browser sign-in, downloads, terminal shortcuts and tray behavior still need testing across platforms. This preview does not provide automatic installation or rollback.

## Components and support

The preview source pins Pi Web **0.23.0**, Pi SDK **1.10.0** and packaged Node.js **24.24.0**. The [security findings](../packaging/findings/security.json) include a high-severity [parse5 advisory](https://github.com/advisories/GHSA-wp8c-jm64-5g84). Installer distribution remains subject to security and redistribution review.

See [troubleshooting](../README.md#troubleshooting-and-support) for startup problems, [contributing](../CONTRIBUTING.md) for bug reports and [security reporting](../SECURITY.md) for sensitive issues.
