# Distribution and upgrades

## Release contents

The desktop version names a **specific tested set**, not a floating `latest` channel. Run `npm run version:check` to see the desktop, Node, Pi Web and Pi SDK pins without installing dependencies. See `src-tauri/payload/versions.json` after building for the actual versions, platform and payload SHA-256. The app also records the version set in the desktop log.

- `packaging/node.json` pins official Node archives and SHA-256 checksums by OS and CPU. `prepare.mjs` downloads and verifies the matching binary before running it, and retains npm/npx. The project shell still prefers the user's tools if present.
- `package.json` pins `@agegr/pi-web`; `package-lock.json` locks production dependencies, including its exact Pi SDK. The SDK must match the version Pi Web declares. No `../pi-web` branch, user profile, auth file, running session, or local development `node_modules` is copied into the distribution.
- The build stages a fresh production `npm ci`, strips the TypeScript Next config to avoid an SWC download at startup, retains native PTY binaries and licenses, and archives the payload. The Rust launcher in a release build ignores `--local` and `PI_DESKTOP_SOURCE` and never falls back to system Node.

## Redistribution review

Before redistribution, follow the [licensing checklist](LICENSING.md). Run `npm run licenses:report` for source inventory and `npm run licenses:check -- --stage .dist/stage` after preparing a native runtime. Runtime preparation preserves npm including documentation, generates notices from the staged packages and host Cargo tree, and writes `src-tauri/payload/THIRD_PARTY_NOTICES.txt` for embedding in the shell. Verify **Settings → About → Legal** offline after installation. A generated document is not distribution clearance.

## Build and verify

Build natively; don't cross-compile. Use Node 24, npm, Rust stable, platform Tauri prerequisites and the OS-provided `tar` (Windows 10/11, macOS 13.5+ or Ubuntu 22.04 x64). Run `npm ci`, `npm run build`, then `npm run runtime:smoke` from the repo. The smoke check verifies the release binary contains this payload's digest, exercises the Rust extractor and cache in a temporary directory, checks package versions, loads `node-pty`, starts the real server using bundled Node, verifies authentication and shuts down. It does not install the app or use a model.

The manual GitHub workflow offers `windows-x64`, `macos-arm64`, `linux-x64` or `all` (all three). It uploads workflow artifacts for seven days, not GitHub Releases. Treat artifacts as visible to anyone with repository read access. Use a native ARM64 Node and Rust toolchain on Mac. Intel Mac builds are not supported. macOS artifacts include the DMG and a zip preserving the `.app` permissions. macOS is ad-hoc signed, not Developer ID signed or notarized. Windows is unsigned. Test on clean machines before wider distribution. Windows WebView2 setup may need an internet connection. Git, shells, local LLM servers, model weights and provider credentials are not bundled.

### Linux AppImage

- Build on a native x86-64 glibc system. CI uses Ubuntu 22.04 with WebKitGTK 4.1 to avoid requiring a newer glibc than necessary. On that release, review and run `bash packaging/linux-deps.sh` before the normal build commands. Other distributions may use different package names.
- `npm run build` produces `src-tauri/target/release/bundle/appimage/*.AppImage`. CI runs the same runtime smoke check as the other platforms, then extracts the AppImage and compares its embedded runtime and manifest with the tested payload. This does not exercise a graphical Linux session.
- Download and unzip the workflow artifact. Mark the AppImage executable (`chmod +x ./<filename>.AppImage`, substituting the actual file name), then launch it as your regular user. If FUSE 2 is unavailable, install your distribution's FUSE 2 compatibility library or run `./<filename>.AppImage --appimage-extract-and-run`. Tray controls require desktop AppIndicator support.

## Upgrade procedure

1. Select a reviewed Pi Web release. Inspect `npm view @agegr/pi-web@<version> dependencies scripts` and update with `npm install --save-exact --package-lock-only --ignore-scripts @agegr/pi-web@<version>`. Review the lockfile and install scripts, then update the exact `allowScripts` entry in `package.json` before a clean `npm ci`. Do not force a newer SDK independently.
2. For a Node update, review the desired Node LTS release, verify the official signed checksums from `https://nodejs.org/dist/v<VERSION>/`, and update the version and platform hashes in `packaging/node.json`. Recheck Node's macOS deployment target when changing major versions.
3. In the upgrade PR, refresh the [security findings](findings/security.json), [license evidence](LICENSING.md), credits, update fixtures and [release notes](../docs/release-notes.md). Verify any resolved advisory against the actual lockfile audit. Run `npm run version:check`, the [project checks](../README.md#checks) and a native build and smoke test. A shell-only update may deliberately keep the runtime pins unchanged.
4. Require `audit` and `check (ubuntu-22.04)` on the current PR head. Squash merge, then sync `main`. Close a superseded dependency proposal only after verifying its intended fix is in the merged tree. Keep the desktop version bump in a separate PR.

## Tagged releases

**No distribution builds on branch pushes or pull requests.** PRs to `main` run read-only Linux checks. Main pushes, PRs and weekly runs check source security. Manual checks and distribution builds never publish. Review the [release security runbook](SECURITY.md) before enabling releases.

### Public stable release sequence

A stable release is a published, non-prerelease `vX.Y.Z` selected as **Latest** on GitHub. A branch, tag, Actions artifact or draft alone is not an update. Stable describes the update channel, not OS signing or notarization. The maintainer publishes manually.

### Prepare and merge

Run `npm run version:patch`, `npm run version:minor` or `npm run version:major` once. The command updates `package.json`, both root version fields in `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and only the `pi-desktop` package in `src-tauri/Cargo.lock`. No dependency resolution, commit, tag or push is performed. Run `npm run version:check`, review the diff, run `npm test` and merge the tested version change into `main`.

On protected `main`, use a version-only PR, squash it with the exact commit subject `Release vX.Y.Z` (no PR suffix) and sync your checkout. For subsequent releases `npm run release:resume` can verify that single-parent bump and stop for `BUILD` before pushing its annotated tag. The public manager rejects direct version pushes. For a clean repository's first release use the manual path below, not a fabricated previous tag. Wait for a green `audit` on the reviewed commit **before** pushing any release tag.

### Rehearse the reviewed commit

1. Record the full squash commit SHA from the version PR. Confirm it is the current `main`, that both PR checks passed, and that `audit` passed on the merged SHA. Check the raw npm audit against the [security policy](SECURITY.md). Do not use an administrator bypass to skip failures.
2. Run **Actions → Build desktop distributions → Run workflow** on `main`, target `all` (or `gh workflow run distribute.yml --ref main -f target=all`). Verify the run's head SHA before relying on it. Public workflow artifacts are accessible before publication; do not include confidential material.
3. Require successful Windows x64, macOS ARM64 and Linux x64 jobs, including the runtime and notice checks. Review warnings against the exact [security](findings/security.json) and [licensing](findings/licensing.json) records. Check each downloaded artifact ZIP against its GitHub SHA-256 digest, compare installer payloads with the tested manifests and confirm the expected versions. Stop for any failed check, missing artifact, changed finding, digest mismatch or unexpected content.
4. Recheck `main` before tagging. If it moved, stop and review the new candidate; never tag untested changes. Obtain explicit maintainer approval for the immutable public tag and draft workflow. The tagged workflow rebuilds everything; do not upload rehearsal files or reuse their checksums.

### Start a release

```sh
git switch main
git pull --ff-only origin main
npm run version:check
npm run release:tag
# Only when ready: run the exact single-tag push printed by release:tag.
```

`release:tag` checks the working tree is clean, the branch is `main`, HEAD equals the live `origin/main`, and the tag is absent locally and remotely. It creates an **annotated local tag only**. Do not use `git push --tags` or move a published tag.

### What Actions does

1. Git tags do not record the branch you were on. A version-shaped tag can start a small validation job, but only a **new** annotated `vX.Y.Z` pointing directly at the current `main` HEAD and matching all manifests and lockfiles passes. Lightweight, updated, deleted, development-only and stale tags do not start the matrix. Published releases are rejected. Runs are serialized per tag.
2. After the [source security gate](../.github/workflows/security.yml) succeeds, the read-only [distribution workflow](../.github/workflows/distribute.yml) checks out that exact commit on Windows x64, Apple Silicon and Linux x64. Each job runs tests, builds, smoke-tests the runtime and checks for lockfile drift. Release runs omit the manual Mac `.app` zip.
3. After all three builds pass, review the exact tag, commit and [signing job](../.github/workflows/release.yml). Compare the SHA-256 of the tagged Windows installer with the Windows job summary. Only then approve `updater-signing` in Actions. The isolated job rechecks the refs and installer digest, signs the Windows EXE with the desktop version, then verifies the signature, filename and version against the [pinned public key](../src-tauri/tauri.windows.conf.json). Rehearsals never sign. This approval does not publish anything.
4. Only the draft job has `contents: write`. It validates the same-run packages and payload manifests, compares the Windows EXE to the signed digest and adds the detached `.exe.sig` before generating `SHA256SUMS.txt`. It rechecks both refs, generates notes and verifies GitHub's upload sizes and digests. **Keep `main` at the release commit until the draft is ready.**
5. Wait for the isolated provenance job. [Verify the five assets and attestations](SECURITY.md#provenance-and-signing), test installation and upgrade, then publish manually. The updater signature is not an Authenticode signature and does not enable automatic installation.

For transient failures use **Re-run failed jobs** on the original run before its artifacts expire. Do not rerun successful builds or re-sign an existing draft. Release artifacts cannot be overwritten; if the inputs or signature change, stop and investigate. An interrupted upload can resume only for a matching draft from the same run, tag object and commit. No existing asset is overwritten; inspect any partial or conflicting uploads manually. A new commit needs a new version and tag. A failure never replaces Latest.

### Review and publish

- Confirm the release is still a draft, targets the reviewed commit and has exactly three installers, the Windows `.exe.sig` and `SHA256SUMS.txt`. Have GitHub CLI and [Minisign](https://github.com/jedisct1/minisign/releases/tag/2.0.1) on `PATH` in a trusted checkout. Run `npm run release:verify -- vX.Y.Z FULL_REVIEWED_COMMIT_SHA` with the actual tag and the version PR's full squash SHA. This checks the files against GitHub, the checksum list, the Windows updater signature and all five attestations. Only `v0.4.0` and `v0.5.0` use the original four-asset verification. Do not publish on a verification failure.
- Review the generated notes against the [user-facing notes](../docs/release-notes.md). Keep security advisories, missing notice disclosures, signing limitations and the workflow marker. Complete the [redistribution review](LICENSING.md) and test clean installation and upgrade from the previous release, including startup, shutdown, preferences and offline notices. A successful workflow is not an installation test.
- For a stable release, the maintainer reviews the draft, leaves **Set as a pre-release** unchecked, selects **Latest** and clicks **Publish release**. Never publish automatically. Check the anonymous [latest release API](https://api.github.com/repos/hydropump5/pi-desktop/releases/latest) and downloads, then repeat provenance verification on a second machine. From the previous version, use **Settings → Updates → Check for updates** and confirm the right installer is offered; after a manual upgrade, confirm the offer clears. Back up the profile and quit the tray instance before installing.

## Installed data

A new payload is verified against the SHA-256 in its matching launcher before first extraction, unpacked into a staging folder, checked for required files, then renamed to `<desktop-version>-<digest-prefix>`. A completed copy is reused on launch. Files live under `%LOCALAPPDATA%\com.hydropump5.pidesktop\runtimes` on Windows, `~/Library/Application Support/com.hydropump5.pidesktop/runtimes` on macOS or `${XDG_DATA_HOME:-$HOME/.local/share}/com.hydropump5.pidesktop/runtimes` on Linux. The writable cache is per-user and trusted after extraction; this is not a signature check. Old versions are retained for rollback. With the app closed, old cache directories can be deleted to reclaim space. Removing the current cache forces re-extraction at next launch.

The shared Pi profile (`~/.pi/agent` or `PI_CODING_AGENT_DIR`) is separate. The installer does not replace a global Pi CLI, system Node, model files, or the user's Pi profile. Opening a newer SDK can still update shared Pi data; back it up before testing major version changes.
