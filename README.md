# Orca Discord Bridge

[![CI](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js version](https://img.shields.io/badge/Node.js-%3E%3D24.4-339933)](package.json)

Discord task posts and signed owner-approval buttons for Orca bots. The bridge posts notices and approval cards to the configured Discord channel or the owner’s DM and sends receipt status back to the Orca item’s chat.

![Illustrated Discord approval card with Approve, Hold, and Other buttons](docs/images/approval-card.png)

- 📣 Post task notices and start Discord threads.
- 🗳️ Give the configured Discord owner one Approve or Hold decision per card for 30 minutes by default, configurable with `cardLifetimeHours`.
- 🔏 Sign decisions with Ed25519 and verify them against the pending Orca ask.
- 🖥️ Run on Linux or macOS over a local Unix socket. Windows is out of scope.

## How it works

1. Use `post` for task notices and `thread` to group updates by topic.
2. Use `card` for a pending Approve/Hold ask. **Other** opens the item link when supplied. Cards without a link show the Orca item number.
3. When the owner chooses an option, the bridge confirms it privately and updates the card with the choice, who selected it and when. It removes the buttons and shows that verification is pending. Invalid taps receive a private explanation and leave the card unchanged.
4. The bridge writes the signed receipt locally and sends Orca status mail containing its path. Delivery retries until expiry.
5. Run `verify` before acting. It checks the signature, expiry, server, item, ask event ID and text hash against the current pending ask. Successful verification consumes the receipt, including in audit mode. The bridge updates the original card with the configured Orca bot’s verification or a rejection reason for a recognized receipt.

## Trust model

Run the bridge and Orca as the same trusted user. The bridge’s secrets must be readable only by that user. The bridge provides no isolation from other processes running as that user, which can also change the pinned key, code and state. The socket, state and receipts are private to that user.

## Install

Follow the [installation guide](INSTALL.md) to configure Discord, choose secret sources and start the bridge with Node, systemd or launchd.

## CLI reference

Invoke the CLI with `node src/cli.ts`. Use `orca-discord` if the executable is on your PATH.

| Command | Action |
| --- | --- |
| `post --text 'Started item #42'` | Post a notice to the configured destination |
| `dm --text 'Reply from Orca'` | Send a direct message to the configured owner in either delivery mode |
| `thread --name 'Item #42' --text 'Starting the review'` | Post a starter with the thread name, create a public thread from it, post the update inside, and print the thread ID |
| `post --thread THREAD_ID --text 'Review complete'` | Post to an existing thread in the configured channel (public threads only) |
| `card --item 42` | Read the pending Orca ask and post its approval card |
| `card --item 42 --thread THREAD_ID` | Post the card in an existing thread (public threads only) and add a single thread mention in the configured channel |
| `card --item 42 --thread-name 'Item #42'` | Post a question in the configured channel and start a public thread from that message for the card |
| `card ./card.json` | Post a card with custom context or an HTTPS item link |
| `verify /absolute/path/to/receipts/REQUEST_ID.json` | Consume a valid receipt and print the verified decision as JSON |

Set `delivery` to `"channel"` to enable the public thread behavior above. With `"dm"`, `thread --name 'project#42' --text 'Start'` sends `[project#42] Start` and prints the DM message ID. Use `post --thread 'project#42' --text 'Update'` to reuse the same prefix. An ID can also serve as the prefix key. All card forms go directly to the owner in DM mode, where thread options have no effect.

In either mode, new text DMs from `ownerId` go to `botAddress` as Orca questions with the subject **Discord DM**. It ignores edits, bot messages, and messages from other users.

The bridge forwards new owner messages in `channelId` and its visible threads according to the settings below. It removes its own mention and sends the text as **Discord channel message**, with the Discord message link and ID and, in threads, the thread name and ID. For messages without text, the link identifies the original message.

| Setting | Default | Purpose |
| --- | --- | --- |
| `requireMention` | `true` | Require an explicit bot @mention in the configured channel and its threads. Set to `false` to forward every new owner message there. |
| `ackEmoji` | `👀` | Reaction added after successful forwarding. The bridge leaves it on the original message. |
| `typingTimeoutSeconds` | `180` | Time to refresh the typing indicator after the latest successful forward in that destination. |

After forwarding, the bridge starts typing in the same channel, thread, or DM and refreshes about every 8 seconds. A successful `orca-discord reply`, `post`, or `dm` in that destination stops the refreshes. Discord lets the last typing indicator expire on its own.

With `requireMention: false`, enable **Message Content Intent** on the app’s **Bot** tab in the Discord Developer Portal. If Discord rejects the intent, the bridge fails startup with setup instructions. Keep **Add Reactions**, **Read Message History**, and the applicable **Send Messages** or **Send Messages in Threads** permissions for the acknowledgment and reply flow. [Discord Gateway intents](https://docs.discord.com/developers/events/gateway#message-content-intent)

Use the IDs from the forwarded question to answer in Discord.

```sh
orca-discord reply --to "$message_id" --in "$channel_id" --text "Reply from Orca"
orca-discord reply --to "$message_id" --in "$thread_id" --text "Answer in the thread"
orca-discord reply --to "$thread_id" --text "Post a thread update without quoting a message"
```

With just a message ID, `reply` defaults to the configured channel. Include `--in` for an exact message reply if the message and an attached thread share an ID.

For `card ./card.json`, supply `item`, `askEventId`, and `ask`. Optional fields include `why`, `itemUrl`, and `links`. Get the current ask event ID and text with `orca bot item show 42 --environment local --json` from `result.item.question.eventId` and `result.item.question.text`.

The embed title shows the question. The description shows its context when distinct from the question. Discord renders the first five Orca options in order as buttons, with labels shortened to 80 characters when needed. Asks without options get Approve and Hold. Supply `itemUrl` to show the Other: open in Orca link.

A DM receipt signs the exact DM channel ID in `channel` and uses `guild: null`. New signed receipts include the zero-based `optionIndex` and full `optionLabel`. Fallback buttons also retain the legacy `choice` field. Custom choices should be applied according to the bound Orca ask. Audit decisions are observational. The Orca read and SQLite replay check are separate operations, so enforce the reported ask revision when applying a decision. Use Orca to answer the ask. Preserve the bridge's local state across restarts to retain replay protection.

## License

[MIT](LICENSE)
