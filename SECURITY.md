# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately with [GitHub private vulnerability reporting](https://github.com/IAMichan/Atrium/security/advisories/new) (the "Report a vulnerability" button on the Security tab). Do not open a public issue.

Include the affected version, steps to reproduce and the impact. We aim to acknowledge a report within 5 days and to share a fix plan within 30 days. We will credit you in the advisory unless you prefer not to be named.

## Supported versions

Atrium is in early development. Only the latest release and the `main` branch receive security fixes.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| `main` | Yes |
| Older releases | No |

## Threat model summary

Atrium runs on your device. It needs no account and no server of ours. The main assets are your chat history and your network sessions.

- **Local API.** The core listens on `127.0.0.1` with a random port. Every request needs a random bearer token, and requests with an unexpected `Origin` are rejected. The token is passed to the app at startup and never written to disk.
- **AI agents.** Off by default. When you turn it on, a second key that opens only the agent routes is written to a file only your user can read. You choose the level: accounts only (the start), read, ask first, or everything. The core checks it. At "ask first", anything other people can notice waits for your answer in the app, which shows exactly what will be sent. At "everything", text that someone sends you could mislead an agent into acting in your name. The key changes with every start and level, and adding or removing an account always needs your answer in the app ([docs/ai-agents.md](docs/ai-agents.md)).
- **Secrets at rest.** Network sessions are encrypted on Windows and Linux with a key that the system keychain protects ([docs/privacy.md](docs/privacy.md#network-sign-ins)). On macOS, and on Linux without a keyring, only file permissions protect them. Messages, mail and files are not encrypted at rest yet (planned, see the [roadmap](ROADMAP.md)). Use full-disk encryption. Optional keys you enter in the app (GIF search, AI) are encrypted with the operating system keychain through Electron safeStorage, and the app refuses to save them when no keychain is available. The sign-in of a sync account is sealed with DPAPI on Windows and with a key from the keyring on Linux; on macOS, and on Linux without a keyring, only file permissions protect it.
- **Isolated login sessions.** Browser-based logins run in a separate, non-persistent Electron session that is wiped after login.
- **Process isolation.** The core is a separate process. A crash or compromise of one connector must not take down the app.
- **Atrium in the cloud.** Optional. Every account is a process of its own that can only open its own folder and only connect to the internet. What is stored is sealed with a key that is only in memory. The running server can read along ([docs/cloud.md](docs/cloud.md#how-it-is-protected)).
- **Passcode.** Optional, for each device. It guards an open Atrium against somebody at the keyboard. The app keeps only salted PBKDF2 hashes (SHA-256, 600,000 rounds) of the passcode and the recovery code, and slows down guessing. It is no encryption: who can read or change the files of your user account can get around it.
- **No telemetry.** There are no analytics or crash reports. Network traffic goes to the messaging networks you connect, plus the optional services you set up yourself: GIF search, an AI endpoint, and sync, through a server run by Infaris or your own, which cannot read your records ([docs/sync.md](docs/sync.md)).
- **Supply chain.** Releases are built in CI, ship with `SHA256SUMS` and a build provenance attestation, the list is signed with a key that the app checks before it updates ([docs/releases.md](docs/releases.md)), and dependencies are tracked by Dependabot and CodeQL.

Out of scope: an attacker with full control of your user account or device, and the security of the messaging networks themselves.

See [docs/architecture.md](docs/architecture.md) for details.
