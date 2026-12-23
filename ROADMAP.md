# Roadmap

This roadmap shows the direction, not promises. Dates are not fixed.

## Now: make it solid

- Test every built-in network with real accounts and fix what breaks. Atrium is early and this has not been done on every network yet.
- Per-account health, reconnect and clear error messages.
- Installers for Windows, macOS and Linux, with checksums and provenance. Code signing when we have the certificates.
- Performance on large inboxes ([docs/performance.md](docs/performance.md)).

## Next

- Microsoft Teams is in, on a connector from a community project. Test it with real work and personal accounts, and follow it closely.
- Discord is in, on a connector its authors still call work in progress. Follow it closely.
- Optional end-to-end encrypted sync between your own devices, through a server run by Infaris or your own ([docs/sync.md](docs/sync.md)): harden it and document self-hosting.
- Encrypted database at rest, with the key in the OS keychain.

## Later

- A mobile companion that acts as a remote screen for your own desktop core over a secure tunnel.
- Push notifications for that app. For Atrium in the browser they are in, also on a phone ([docs/web.md](docs/web.md#notifications)); test them on real phones.
- More languages for the interface. English, Dutch, German, French and Spanish are in, the last three without a check by a native speaker yet; see "Translations" in [CONTRIBUTING.md](CONTRIBUTING.md) for adding one.

## Non-goals

- No required accounts and no service we run that you depend on. Sync is optional, only sends encrypted records, and works with a server of your own instead of the standard one.
- No telemetry or analytics.
- No bulk messaging, spam tools or account automation.
- No bypassing end-to-end encryption or network security measures.
- No ads, no paywall on the number of accounts.
- No use of other products' names, logos or branding.
