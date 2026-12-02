# Orca Discord Bridge

[![CI](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js version](https://img.shields.io/badge/Node.js-%3E%3D24.4-339933)](package.json)

Discord task posts and signed owner-approval buttons for Orca bots. The bridge posts notices and approval cards to one Discord channel and sends receipt status back to the Orca item’s chat.

- Post start and completion notices or start a Discord thread from a shell.
- Offer the configured Discord owner one Approve or Hold decision per card for 30 minutes.
- Bind each Ed25519 receipt to the original ask and verify it once against the pending Orca item.
- Run on Linux or macOS with a local Unix socket and the Discord Gateway. Windows is out of scope.

## Quick start

1. Create the Discord bot and grant it access to one channel using the setup below.
2. Install Node.js 24.4+ and Orca, then run `npm ci` and `npm run check` in this checkout.
3. Configure the token source, signing key source and public pin. Start with `audit: true`.
4. Start the bridge with Node, systemd or launchd as described below.

When a card includes an HTTPS item link, **Other** opens that link in a browser. Cards without a link show the item number to open in Orca.

## Trust model

Run the bridge and Orca as the same trusted user. The bridge’s secrets must be readable only by the bridge’s user. The bridge provides no isolation from other processes running as that user, which can read the secrets or change the code, config, pinned key and state. The socket, state and receipt directory are private to that user.

Discord status mail is a wake-up hint. Run the verifier before acting. It checks the signed server, item, ask event ID, and text hash against the current pending ask. Successful verification consumes the receipt, even in audit mode. Answer the ask in Orca if needed.

## Discord Developer Portal

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), click **New Application**, and name the app. In **General Information**, copy the **Application ID** and leave **Interactions Endpoint URL** blank.
2. Open **Bot**. Use **Reset Token** to obtain the bot token and store it using your chosen secret source. Leave **Presence Intent**, **Server Members Intent**, **Message Content Intent**, and **Requires OAuth2 Code Grant** off. The service requests only the Guilds intent. [Discord getting started](https://docs.discord.com/developers/quick-start/getting-started)
3. In **Installation**, enable **Guild Install** only. To use the explicit URL below, set **Install Link** to **None**. Turn **Public Bot** off if only the app owner needs to install it. As the app owner with **Manage Server** on the target server, open this URL with the application ID substituted:

   ```text
   https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=84992
   ```

   The permission mask grants **View Channel**, **Send Messages**, **Embed Links**, and **Read Message History**. Message buttons require no separate permission bit. Select the target server and authorize the bot. Use member-specific channel or category overrides to restrict access to the intended channel and deny **View Channel** elsewhere. [Discord permission bits](https://docs.discord.com/developers/topics/permissions)
4. In Discord, enable **User Settings → Advanced → Developer Mode**. Right-click the target channel and select **Copy Channel ID**. Right-click the owner's account and select **Copy User ID**. Use those IDs as strings in the config.

## Configuration

The service and CLI read `~/.orca/discord-bridge/config.json` by default. Set `ORCA_DISCORD_CONFIG` to override that path in both.

```sh
install -d -m 700 "$HOME/.orca/discord-bridge"
cp config.example.json "$HOME/.orca/discord-bridge/config.json"
chmod 600 "$HOME/.orca/discord-bridge/config.json"
```

| Setting | Purpose |
| --- | --- |
| `channelId`, `ownerId` | Discord text channel for posts and Discord user allowed to decide |
| `botAddress` | Orca bot address for receipt status mail, such as `bot:<id>` |
| `tokenSource`, `signingKeySource` | Sources for the Discord token and base64-encoded PKCS#8 Ed25519 private key |
| `socketPath` | Absolute path to the local Unix socket, up to 103 bytes on macOS or 107 bytes on Linux |
| `publicKeyPath`, `orcaPath` | Absolute paths to the pinned Ed25519 public key and Orca CLI |
| `audit` | Start with `true` to record audit-only decisions |

Edit the config with your IDs and absolute paths. Give `socketPath` a dedicated parent directory. The service creates it with mode 0700 and stores SQLite state and the `receipts/` directory there.

### Secret sources

Choose a source independently for each secret. The bridge trims leading and trailing whitespace and rejects empty values.

| Source | Example |
| --- | --- |
| Environment variable inherited by the bridge | `{"type":"env","name":"ORCA_DISCORD_TOKEN"}` or `{"type":"env","name":"ORCA_DISCORD_SIGNING_KEY"}` |
| Absolute path to a regular file owned by the bridge user with Unix mode 0600 | `{"type":"file","path":"/home/you/.orca/discord-bridge/signing.key"}` |
| Command that exits successfully and writes the secret to stdout | `{"type":"command","argv":["/usr/bin/pass","show","orca/discord-token"]}` |

Commands run directly with an argument array, inherit the bridge's environment, and have a 10-second timeout. Use the same form for 1Password's `op read`, `systemd-creds decrypt`, or macOS's `security find-generic-password`. Configure the program so it can read the secret unattended. Keep secret values out of command arguments and checked-in files.

Generate an Ed25519 pair for the example file source. This creates both files exclusively with mode 0600. Set both paths in the config to match.

```sh
node --input-type=module -e '
  import { generateKeyPairSync } from "node:crypto";
  import { writeFileSync } from "node:fs";
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const options = { flag: "wx", mode: 0o600 };
  writeFileSync(process.argv[1], publicKey.export({ type: "spki", format: "pem" }), options);
  writeFileSync(process.argv[2], privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"), options);
' "$HOME/.orca/discord-bridge/public.pem" "$HOME/.orca/discord-bridge/signing.key"
```

## Running the bridge

### Plain Node on Linux or macOS

Start the bridge from the checkout with `node src/service.ts`. If your config uses an environment source, supply the named variable in the environment that starts Node. For an interactive token prompt in Bash, run `read -rs ORCA_DISCORD_TOKEN` and then `export ORCA_DISCORD_TOKEN`. From another terminal run `node src/cli.ts post --text 'Bridge online'`.

### Linux with systemd

Copy the [systemd user unit](examples/orca-discord-bridge.service) to `~/.config/systemd/user/orca-discord-bridge.service` and replace its Node and checkout paths. For unattended startup, configure a file or command source, or add an `EnvironmentFile=` pointing to a private 0600 file containing the named secret variables. Stop any foreground instance before starting the unit.

```sh
systemctl --user daemon-reload
systemctl --user enable --now orca-discord-bridge.service
journalctl --user -u orca-discord-bridge.service
```

### macOS with launchd

Copy the [LaunchAgent template](examples/com.example.orca-discord-bridge.plist) to `~/Library/LaunchAgents/` and edit the absolute paths. Configure a secret source accessible to the agent. Stop any foreground instance before loading it.

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.example.orca-discord-bridge.plist"
```

### macOS Keychain example

Run `security add-generic-password -a orca-discord -s 'Orca Discord bridge token' -T /usr/bin/security -w` and enter the token at the hidden prompt. Use a command source like this, replacing the account, service and path with your own.

```json
{
  "type": "command",
  "argv": ["/usr/bin/security", "find-generic-password", "-w", "-a", "orca-discord", "-s", "Orca Discord bridge token", "/Users/you/Library/Keychains/login.keychain-db"]
}
```

Use a separate item for the signing key and keep the login Keychain unlocked while the bridge runs. Existing configurations using `tokenItem`, `signingKeyItem`, and optional `keychainAccount` continue to read the same login Keychain items. When `keychainAccount` is omitted, it defaults to the local username. An explicit source takes precedence for its corresponding secret. The bridge checks that the private key matches the configured public pin at startup.

## CLI and Orca handoff

Add `src/cli.ts` to PATH via an executable symlink called `orca-discord`, or invoke `node src/cli.ts` directly. Once Node and the CLI are on PATH, the commands work from a plain shell.

```sh
orca-discord post --text 'Started item #42 — review service setup'
orca-discord thread --name 'Item #42' --text 'Starting the review'
orca-discord post --thread <thread-id> --text 'Review complete'
orca-discord card --item 42
orca-discord verify /absolute/path/to/receipts/REQUEST_ID.json
```

The `thread` command prints the ID of the new public thread. Use that ID or an existing public thread ID from the configured channel with `post --thread`. The bot needs Create Public Threads and Send Messages in Threads permissions.

Use `card --item` for a single Approve/Hold ask. It reads the pending question and options from Orca, and binds the card to that ask event ID. Use `orca-discord card ./card.json` when you want to supply an HTTPS item link or custom context.

Example `card.json`:

```json
{
  "item": "42",
  "askEventId": "e2580",
  "title": "Restart the service?",
  "ask": "Approve restarting the service to load the reviewed change?",
  "why": "The change is staged and the restart briefly interrupts service.",
  "itemUrl": "https://example.com/orca/items/42",
  "links": ["https://example.com/reviews/42"]
}
```

Use `orca bot item show 42 --environment local --json` to get `result.item.question.eventId` and `result.item.question.text`. Supply those as `askEventId` and `ask` and supply an HTTPS `itemUrl` if one is available. Omit `itemUrl` to show “Open item #42 in Orca” in the card. Use this for single Approve/Hold asks. In an audit pilot, use a scratch item and try both an owner and non-owner account. The bridge writes the signed receipt locally, sends status mail from `discord-bridge` containing its path to the item's Orca chat, and updates the card. Interrupted status delivery retries until expiry using one Orca mutation request ID per receipt.

On receipt, run `verify` and read the JSON output. The verifier reads the current pending ask from local Orca and rejects a receipt if the server, item, revision, or text hash differs, even when a replacement uses identical wording. It records the request ID in SQLite before returning the decision. The Orca read and the bridge's SQLite insert are separate operations. An action that can race an Orca ask change must enforce the reported revision when applying the decision. Audit decisions are observational. In an enabled approval workflow only a verified `approve` with `audit: false` can grant approval for the matching pending ask. Use native Orca for answering or replacing the ask. Preserve the local state across restarts to retain replay protection, and stop the bridge before rotating its signing key.


## Troubleshooting

| Symptom | Check |
| --- | --- |
| Service restarts or Discord login fails | Check the bridge log and whether the configured secret sources are accessible in its runtime environment. |
| Connected to Discord but unable to post | Check the bot’s guild installation, the channel ID, and the channel’s View Channel, Send Messages and Embed Links overrides. |
| Card command rejects an item | Check that the local Orca item still has a pending ask and that its question fits on one card. |
| Receipt mail is delayed | Look in the socket directory’s `receipts/` folder and check the service log for delivery retries. |
| Receipt verification is rejected | Check expiry, the pinned public key, the pending ask revision and whether the receipt has already been consumed. |

Run `npm run check` to typecheck and run the receipt and card-binding tests.
