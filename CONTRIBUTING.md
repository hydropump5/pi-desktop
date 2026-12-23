# Contributing to Pi Desktop

For a security concern, use [private reporting instructions](SECURITY.md) instead of an issue or pull request.

## Where to start

Search existing issues, including closed ones. For an ordinary bug, include your OS and CPU, the versions shown in **Settings → About**, installation method, steps to reproduce, expected result and actual result. Use a disposable project and remove personal details. For a larger change, discuss the problem and proposed scope before implementing it.

Pi Desktop owns native windows, tray behavior, startup and shutdown, packaging and updates. The chat interface and server come from [Pi Web](https://github.com/agegr/pi-web); the agent also uses the [Pi SDK](https://github.com/earendil-works/pi). If the problem also occurs outside the desktop wrapper, link existing upstream work rather than duplicating reports. If unsure which project is responsible, explain what you observed here.

## Make a change

1. Start a branch from current `main`. Follow the [development setup](README.md#develop-against-the-pinned-version). Use `npm run dev` to avoid restarting active conversations when files change.
2. Keep changes focused. Add a regression test for changed behavior where practical. Keep generated builds, private profiles and credentials out of Git. Use a clean test profile for screenshots and reproductions.
3. Run `npm run version:check` and the relevant [checks](README.md#checks). For UI changes, check narrow windows, keyboard navigation and both themes. For runtime changes, verify startup, authentication and clean shutdown. Don't use live credentials for routine tests.
4. Open a pull request against `main`. Explain the problem, solution, tests run and platforms not tested. Flag changes to dependencies, license obligations, permissions or user data. Do not include release tags or unrelated version bumps.

For automation proposals, follow the [engineering principles](AGENTS.md). Explain why existing tooling does not meet the need and how the change could be reversed.
