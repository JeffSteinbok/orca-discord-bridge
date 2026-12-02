# Orca Discord Bridge

[![CI](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js version](https://img.shields.io/badge/Node.js-%3E%3D24.4-339933)](package.json)

Discord task posts and signed owner-approval buttons for Orca bots. The bridge posts notices and approval cards to one Discord channel and sends receipt status back to the Orca item’s chat.

![Illustrated Discord approval card with Approve, Hold, and Other buttons](docs/images/approval-card.png)

- 📣 Post task notices and start Discord threads.
- 🗳️ Give the configured Discord owner one Approve or Hold decision per card for 30 minutes.
- 🔏 Sign decisions with Ed25519 and verify them against the pending Orca ask.
- 🖥️ Run on Linux or macOS over a local Unix socket. Windows is out of scope.

## How it works

1. Use `post` for task notices and `thread` to group updates in a public thread.
2. Use `card` for a pending Approve/Hold ask. **Other** opens the item link when supplied. Cards without a link show the Orca item number.
3. The bridge writes the signed receipt locally and sends Orca status mail containing its path. Delivery retries until expiry.
4. Run `verify` before acting. It checks the signature, expiry, server, item, ask event ID and text hash against the current pending ask. Successful verification consumes the receipt, including in audit mode.

## Trust model

Run the bridge and Orca as the same trusted user. The bridge’s secrets must be readable only by that user. The bridge provides no isolation from other processes running as that user, which can also change the pinned key, code and state. The socket, state and receipts are private to that user.

## Install

Follow the [installation guide](INSTALL.md) to configure Discord, choose secret sources and start the bridge with Node, systemd or launchd.

## CLI reference

Invoke the CLI with `node src/cli.ts`. Use `orca-discord` if the executable is on your PATH.

| Command | Action |
| --- | --- |
| `post --text 'Started item #42'` | Post a notice in the configured channel |
| `thread --name 'Item #42' --text 'Starting the review'` | Create a public thread and print its ID |
| `post --thread THREAD_ID --text 'Review complete'` | Post to a public thread in the configured channel |
| `card --item 42` | Read the pending Orca ask and post its approval card |
| `card --item 42 --thread THREAD_ID --notify-text 'Needs you: review item #42'` | Post the approval card in an existing public thread and optionally post a short link in the configured channel |
| `card ./card.json` | Post a card with custom context or an HTTPS item link |
| `verify /absolute/path/to/receipts/REQUEST_ID.json` | Consume a valid receipt and print the verified decision as JSON |

For `card ./card.json`, supply `item`, `askEventId`, `title`, and `ask`. Optional fields include `why`, `itemUrl`, and `links`. Get the current ask event ID and text with `orca bot item show 42 --environment local --json` from `result.item.question.eventId` and `result.item.question.text`.

Audit decisions are observational. Only a verified `approve` with `audit: false` can grant approval. The Orca read and SQLite replay check are separate operations, so enforce the reported ask revision when applying a decision. Use Orca to answer the ask. Preserve the bridge's local state across restarts to retain replay protection.

## License

[MIT](LICENSE)
