# Reporting a security issue

**Do not post vulnerability details in a public issue, pull request, discussion or build log.** This includes instructions for bypassing local authentication, exposing sessions, executing commands or substituting a release artifact.

Use **Security → Report a vulnerability** on the [Pi Desktop repository](https://github.com/hydropump5/pi-desktop/security) if available. If the button is unavailable and you have no private maintainer contact, request a private reporting channel in an issue **without describing the vulnerability**. Wait for a private channel before sending any details.

In private, include the affected desktop and runtime versions, OS and architecture, how the app was installed, prerequisites, observed impact and minimal reproduction steps using dummy data. Never include real tokens, provider keys, cookies, private source code or session transcripts. If credentials may have leaked, revoke them with the provider.

## Scope and support

The project is in preview. Report the affected version even if you cannot reproduce on a newer build. There is no guaranteed backport window or response time. If the issue involves a bundled dependency, explain how it affects the desktop app and link any already-public advisory. Coordinate unpublished details privately with the relevant upstream maintainers.

Pi Desktop runs local tools with your account's permissions. A separate agent profile is not a sandbox. Use trusted projects and extensions, and avoid running the app with elevated privileges. See [local data and network access](README.md#local-data-and-network-access) and the [maintainer release controls](packaging/SECURITY.md).
