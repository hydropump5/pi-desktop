# Working on Pi Desktop

Pi Desktop is an independent Tauri wrapper around Pi Web. Prioritize a safe, useful desktop experience over expanding the build system. Start with the [README](README.md) and [contribution guide](CONTRIBUTING.md).

## Engineering decisions

- **Build what is specific to Pi Desktop.** Own window behavior, server supervision, runtime assembly, desktop integration and tests of those boundaries. Use the supported Pi Web release and its matching SDK. Prefer upstream fixes to maintaining forks, editing compiled assets or overriding upstream dependency choices.
- **Integrate before inventing.** Before adding generic signing, update, vulnerability, licensing, testing or release automation, check whether existing project tools or a maintained solution cover the need. Compare platform coverage, trust and permissions, maintenance effort, cost and failure recovery. Explain the specific gap before proposing custom code.
- **Distinguish essential, beneficial and optional work.** State the user impact and the decision a check protects. A known limitation need not become a milestone. Document the impact, workaround and reason to revisit it; let the maintainer decide what to defer. Do not treat deferral as permission to waive a release safeguard or redistribution obligation.
- **Replace incrementally.** Don't rewrite a working pipeline just because an alternative exists. Trial one change at a time, compare results against the current behavior, retain a rollback path and remove superseded automation once equivalent coverage is demonstrated. Keep application-specific tests even when replacing their runners.

## Working safely

- Preserve uncommitted work and active agent sessions. Use `npm run dev` or `npm run dev:local` by default. Watch modes restart the server; never use them while work depends on that instance. Don't stop the user's running app to run tests.
- Keep the local server authenticated and loopback-only. Never commit credentials, logs, user profiles, session history or signing material. Use isolated test profiles and avoid real provider calls unless requested.
- Preserve manual release publication, least-privilege workflows, immutable source selection and verification. Acknowledging a finding is not distribution approval. Do not bypass failing checks. Obtain explicit maintainer approval before changing release policy, creating tags, publishing artifacts or changing repository visibility.
- Use `npm test` and `npm run version:check` for relevant JavaScript and packaging changes. For Rust changes, run the [Rust checks](README.md#checks). For documentation, check links and examples. Report what was actually tested, what remains unverified and any blockers. A passing build does not establish that an installer, update or interactive session works.
