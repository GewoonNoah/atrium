# Contributing to Atrium

Thanks for helping. This guide covers setup, layout, standards and how to submit a change.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, see [SECURITY.md](SECURITY.md).

## Repository layout

```
core/      Go daemon `atriumd`: bridges, localmx, store, API
app/       Electron + React + TypeScript desktop app
docs/      Architecture, API, privacy, FAQ, guides
.github/   CI, release and security workflows, templates
```

Key paths:

- `core/cmd/atriumd`: the daemon entry point.
- `core/cmd/atrium-agent`: the small program that AI agents start ([docs/ai-agents.md](docs/ai-agents.md)).
- `core/internal/bridges`: the network connectors. Most are in `connectors.go`; Telegram, Teams and Signal have a file of their own.
- `core/internal/bridges/localmx.go`: the in-process Matrix connector that feeds the Atrium data model.
- `core/cmd/atrium-sync` and `core/internal/sync*`: the optional sync server and client ([docs/sync.md](docs/sync.md)).
- `app/`: UI code. It talks to the core only through the local API in [docs/api.md](docs/api.md).

## Where to start

- Issues labelled [good first issue](https://github.com/IAMichan/Atrium/labels/good%20first%20issue) or [help wanted](https://github.com/IAMichan/Atrium/labels/help%20wanted) are ready to pick up.
- Connect a network and tell us what works and what does not. This helps most right now.
- Translate the interface, see [Translations](#translations).
- Planning something large? Open an issue or a [discussion](https://github.com/IAMichan/Atrium/discussions) first, so we can agree on the direction.

## Setup

You need Go (the version in `core/go.mod`), Node.js 22.12 or newer and `git`. `make` is optional; every make target is a short command you can run by hand (see the README). The core builds with `CGO_ENABLED=0`, so no C compiler is needed.

### Windows

1. Install Go, Node.js 22.12 or newer and Git for Windows (it includes Git Bash).
2. Optional: install `make` (for example `winget install ezwinports.make`) and run `make` from Git Bash. Without it, use the commands in the README.

### macOS

```sh
brew install go node@22
```

### Linux

Install Go and Node.js 22.12 or newer from your package manager or from their websites, plus `git`. For Electron on Debian or Ubuntu you may need `libgtk-3-0 libnss3 libasound2`.

### App dependencies

```sh
npm --prefix app ci
```

## Everyday commands

| Command     | What it does                                            |
| ----------- | ------------------------------------------------------- |
| `make dev`  | Build the core, then start the app with hot reload      |
| `make core` | Build `core/bin/atriumd` and `core/bin/atrium-agent`    |
| `make demo` | Run the core with sample data, no networks              |
| `make test` | Go and app tests                                        |
| `make lint` | go vet, gofmt check, eslint, format check and typecheck |
| `make fmt`  | Format all code                                         |

To work on the UI without the core, run `cd app && npm run dev:web` for the mock UI.

## Coding standards

### Go

- Format with `gofmt`. CI runs `gofmt -l` and `go vet`.
- Keep the core pure Go (`CGO_ENABLED=0`). Do not add cgo dependencies without a discussion. Signal is the one exception, behind the build tag `signal` ([docs/signal.md](docs/signal.md)).
- A new dependency needs a licence that fits AGPL-3.0-only. Run `node scripts/licenses.mjs` after adding one: it puts the licence text in `THIRD-PARTY-LICENSES.txt`, which comes with every installer.
- Pass `context.Context` first, wrap errors with `%w`, and never log message content, tokens or phone numbers.
- Add tests next to the code. Use the race detector locally when you touch concurrency: `go test -race ./...`.

### TypeScript

- Lint with eslint and format with prettier. CI runs `npm run lint`, `format:check`, `typecheck` and the Vitest tests.
- No `any` without a comment explaining why.
- The UI must not know Matrix. It only knows the domain model from the local API.
- Keep interactions under 100 ms. Do not block the main thread.

## Translations

Write texts in English where they are used; do not wrap them. While the app is built, `app/i18n` replaces every text that is in the dictionaries of `app/src/renderer/src/locales/` (`nl.json`, `de.json`, `fr.json` and `es.json`) by a lookup. A text without a translation shows in English. All dictionaries have the same texts, which a test checks: add a new text to each of them.

- `npm run i18n` (in `app/`; `npm run i18n -- de` for German) lists what has no translation yet, including things that are not texts, such as class names. Leave those out.
- `{0}` stands for a value: `` `Archived ${title}` `` is the key `Archived {0}`.
- Write a sentence as one text. Do not build it from pieces, and give one and many a text of their own: other languages have another order of words.
- Text from the core or a network goes through `td()` in `lib/i18n.ts` where it is shown.

To add a language:

1. Put it in `app/src/shared/languages.ts`, with its own name and the locale for dates.
2. Copy a dictionary to `locales/<code>.json`, translate the values, and let `lib/i18n.ts` and `src/main/lang.ts` load it. `npm run typecheck` and `npm test` tell what is missing.
3. In the core: the dates of mail templates (`internal/mail/templates.go`), the answer to an invitation (`internal/mail/invite.go`) and the notifications (`internal/push/words.go`).
4. Optional: times that people type (`lib/when.ts`) and the filters of the mail search (`internal/mail/find.go`).

Atrium starts in English; people choose another language in Settings, System.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat(core): ...`, `fix(app): ...`, `docs: ...`, `chore: ...`.
- Sign off every commit with the Developer Certificate of Origin: `git commit -s`. This adds a `Signed-off-by:` line and states that you have the right to submit the work under the project license ([developercertificate.org](https://developercertificate.org/)).
- Keep pull requests small and focused. Fill in the template. The title of a `feat`, `fix` or `perf` pull request ends up in "What's new" of the next beta, on GitHub and in the app, so write it for people who use Atrium. The release on GitHub and "What's new" in the app name you next to your change and thank everyone who helped, from the authors and `Co-authored-by` lines of the commits. Update docs and `CHANGELOG.md` (Unreleased) when behavior changes.
- CI must be green (`ci-ok`) before a maintainer merges. It only runs the jobs your change can affect ([scripts/ci-changes.mjs](scripts/ci-changes.mjs)); skipped jobs are fine.

On each system CI splits the longest Go test suites by the first letter after `Test`. The `rest` group includes examples, fuzz seeds and any name outside the letter groups. The `packages` group runs every other package once. On installer pull requests each system runs its full suite on one runner, leaving room for packaging. The archive builds also build the other commands and run vet for the three primary targets. To reproduce a failure, run `go test ./...` in `core/` or copy the filter from the job. The app checks run in parallel. The desktop build also runs the smoke test when needed. Only pushes to `main` save the clean app installation and the tested demo core for reuse.

## Adding a network

See [docs/adding-a-network.md](docs/adding-a-network.md). Open a "Network request" issue first so we can agree on scope and risks.

## License

Contributions are licensed under AGPL-3.0-only, like the rest of the project.

## Releases

Releases make themselves, in two steps:

1. **Beta.** After every green CI on `main` that changed the app or the core (tests and docs do not count), the Beta workflow takes the newest green commit, builds it, installs and starts every installer on Windows, macOS and Linux, updates each system to a throwaway next version, publishes the beta and checks the published files. A release that is being made is always finished first; the next one then has everything that was merged meanwhile, not one release per merge. Only the newest run waits; GitHub shows the ones it replaces as cancelled.
2. **Stable.** On working days the Stable workflow takes the newest beta that is the last one of its version and has been out for 24 hours, builds the same commit as a stable version, with the same tests, and publishes that as the latest release. Newer betas can keep coming out meanwhile. A beta from before a change to the release steps (`build.yml`, `installer.yml`, `publish.yml` or `check.yml`) is skipped, because its code may not have what the new steps need. The next stable release waits for a beta made with those steps.

If anything fails, the run stops and the last release stays the latest one.

| To do this                           | Use                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------- |
| Turn automatic stable releases off   | Repository variable `AUTO_RELEASE` = `false`. Then only betas are automatic. |
| Wait longer or shorter than 24 hours | Repository variable `STABLE_AFTER_HOURS`                                     |
| Hold back the next stable release    | An open issue with the label `release-blocker`                               |
| Make the newest beta stable now      | **Actions, Stable, Run workflow**                                            |
| Choose the number of the next beta   | **Actions, Beta, Run workflow**, or push a tag such as `v0.2.0-beta.101`     |

### Atrium in the cloud

The Cloud workflow brings every beta that changes the core to [atrium-cloud.infaris.app](docs/cloud.md) as soon as it is out. Between 22:00 and 07:00 in Amsterdam it waits, because after an update the accounts need one of their devices to open Atrium; the run of 09:07 UTC picks up what is left. It builds the program itself, starts it as a test, uploads it and checks that it is live. When something fails the run fails and GitHub mails about it; nothing is rolled back by itself, because older code may not be able to read the folders.

It needs one thing, once: a deploy token of only that site. This makes one and puts it in the secret `INFARIS_HOSTING_TOKEN`, with the site in the variable `INFARIS_HOSTING_SITE`:

```sh
npx -y @infaris/guard-cli hosting deploy-tokens create --name github --site atrium-cloud --github IAMichan/atrium
```

| To do this                                      | Use                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Update now                                      | **Actions, Cloud, Run workflow**                                                               |
| Turn automatic updates off                      | Repository variable `AUTO_CLOUD` = `false`                                                     |
| Go on after a version that was uploaded by hand | Check that the newest beta has everything that is in it, then **Actions, Cloud, Run workflow** |

### The page of Atrium in the browser

The Page workflow brings a new page to atrium-sync [without a restart](docs/web.md#a-new-page-without-a-restart), after every green CI on `main`. It goes through [atrium-page.infaris.app](https://atrium-page.infaris.app/page.txt), where atrium-sync looks every minute. Hosting keeps `page.txt` for up to 5 minutes, so a page can take a few minutes more to go live. Without the variable `INFARIS_PAGE_SITE` the workflow is off, and the page only changes when atrium-sync itself is built again.

| What                                             | Where                                                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| `INFARIS_PAGE_SITE`                              | Repository variable: the site on Hosting that has only the page             |
| `ATRIUM_SYNC_PAGE`                               | Repository variable, and a variable of atrium-sync: the address of that site |
| `INFARIS_PAGE_TOKEN`                             | Secret of the environment `page`: a deploy token of only that site          |
| `PAGE_SIGNING_KEY`                               | Secret of the environment `page`: from `node scripts/page.mjs key <file>`   |
| `ATRIUM_SYNC_PAGE_KEYS`                          | Variable of atrium-sync: the public key that the same command prints        |

Only `main` can use the environment `page`. The deploy token expires on 29 March 2027. Make a new one before that, for the site `atrium-page`, and put it in the secret by hand: with `--github` the command would replace the token of Atrium in the cloud.

Hosting builds atrium-sync itself only when its own code changes. The watch paths there are the `Dockerfile`, `.dockerignore`, `scripts/server-id.mjs` and the list in [scripts/server-id.mjs](scripts/server-id.mjs). When that list changes, change the watch paths too, before you merge. Changing them replaces the whole list:

```sh
npx -y @infaris/guard-cli hosting project watch-paths show --site atrium-sync
npx -y @infaris/guard-cli hosting project watch-paths set --site atrium-sync --paths <all paths, with commas>
```

The workflow fails when atrium-sync does not show the new page within half an hour. Most likely it then does not run the newest code of the server: build it again with `hosting redeploy --site atrium-sync`, or from the site in Hosting.

### Versions

A version gets betas for a day. The first beta after that starts the next version, so `v0.2.0-beta.101` can follow `v0.1.0-beta.117` before `v0.1.0` is out. The first beta of a version is number 101, because GitHub sorts the releases page as text and would show `beta.9` above `beta.12`. Only the last beta of a version can become stable: `v0.1.0` counts as newer than all its betas, so nobody on a beta ever goes back to older code.

Close a `release-blocker` as completed when it is fixed: only betas made after that can become stable. Close it as not planned when it was a false alarm: then the betas that were waiting still count.

Commit titles since the version before set the version: `feat:` raises the middle number, anything else the last one.

The app updates itself from these releases, so a release must carry `latest.yml`, `latest-linux.yml`, `Atrium-win-x64.exe.blockmap` and `SHA256SUMS` beside the installers, and the file names must stay as they are. `SHA256SUMS.sig` is its signature ([docs/releases.md](docs/releases.md)). A pull request that touches the installers or the updater runs the whole installer build and its tests too.

The [build workflow](.github/workflows/build.yml) shares one desktop bundle and changelog between the Windows and Linux packages. Each Mac builds them alongside its core and share extension. The [installer workflow](.github/workflows/installer.yml) packages that bundle with the core for each system. Each format has its own installation test. Windows, Linux and both Mac architectures also update a separate copy. When adding a native dependency, include its target files in the desktop archive and in `app/electron-builder.yml`.
