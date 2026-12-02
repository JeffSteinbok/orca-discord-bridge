# Orca Discord Bridge

[![CI](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/JeffSteinbok/orca-discord-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Orca Discord Bridge is a macOS service that posts Orca task notices and approval cards to one Discord channel. It returns signed decisions to the Orca item’s chat.

- 📣 Post start and completion notices from a shell.
- 🗳️ Offer the configured Discord owner one Approve or Hold decision per card for 30 minutes.
- 🔏 Bind each Ed25519 receipt to the original ask and verify it once against the pending Orca item.
- 🖥️ Run locally with a Unix socket, the Discord Gateway and macOS Keychain.

## Quick start

1. Create the Discord bot and grant it access to one channel using the setup below.
2. Install Node.js 24.4+ and Orca, then run `npm ci` and `npm run check` in this checkout.
3. Install the config, Keychain entries and signing pin as shown under macOS setup. Start with `audit: true`.
4. Start `node src/service.ts` or install it as a LaunchAgent. Run `node src/cli.ts post --text 'Bridge online'`.

When a card includes an HTTPS item link, **Other** opens that link in a browser. Cards without a link show the item number to open in Orca.

## Trust model

Run the service and Orca as the same trusted macOS user. The bridge reads its login Keychain entries with macOS’s `/usr/bin/security` and captures the values over a private subprocess pipe. The macOS user can invoke that utility and change the bridge code, config, pinned public key or SQLite state, so the bridge provides no isolation from other processes running under that user. The socket, state and receipt directory are private to that user. Discord status mail is a wake-up hint. Run the verifier before acting. It checks the signed server, item, ask event ID, and text hash against the current pending ask. The verifier consumes a receipt on successful verification, even in audit mode. It does not write a native Orca answer.

## Discord Developer Portal

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), click **New Application**, and name the app. In **General Information**, copy the **Application ID** and leave **Interactions Endpoint URL** blank.
2. Open **Bot**. Use **Reset Token** to obtain the bot token and enter it in Keychain as described below. Leave **Presence Intent**, **Server Members Intent**, **Message Content Intent**, and **Requires OAuth2 Code Grant** off. The service requests only the Guilds intent. [Discord getting started](https://github.com/discord/discord-api-docs/blob/main/developers/quick-start/getting-started.mdx)
3. In **Installation**, enable **Guild Install** only. To use the explicit URL below, set **Install Link** to **None**. Turn **Public Bot** off if only the app owner needs to install it. As the app owner with **Manage Server** on the target server, open this URL with the application ID substituted:

   ```text
   https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=84992
   ```

   The permission mask grants **View Channel**, **Send Messages**, **Embed Links**, and **Read Message History**. Message buttons require no separate permission bit. Select the target server and authorize the bot. Use member-specific channel or category overrides to restrict access to the intended channel and deny **View Channel** elsewhere. [Discord permission bits](https://github.com/discord/discord-api-docs/blob/main/developers/topics/permissions.mdx)
4. In Discord, enable **User Settings → Advanced → Developer Mode**. Right-click the target channel and select **Copy Channel ID**. Right-click the owner's account and select **Copy User ID**. Use those IDs as strings in the config.

## macOS setup

Use Node.js 24.4 or newer and a working local Orca CLI.

```sh
npm ci
npm run check
install -d -m 700 "$HOME/.orca/discord-bridge"
cp config.example.json "$HOME/.orca/discord-bridge/config.json"
chmod 600 "$HOME/.orca/discord-bridge/config.json"
```

### Configuration

| Setting | Purpose |
| --- | --- |
| `channelId`, `ownerId` | Discord text channel for posts and Discord user allowed to decide |
| `botAddress` | Orca bot address for receipt status mail, such as `bot:<id>` |
| `keychainAccount`, `tokenItem`, `signingKeyItem` | Login Keychain account and service names |
| `socketPath` | Absolute path to the local Unix socket |
| `publicKeyPath`, `orcaPath` | Absolute paths to the pinned Ed25519 public key and Orca CLI |
| `audit` | Start with `true` to record audit-only decisions |

Edit the config with your IDs, Keychain item names, and absolute paths. Give `socketPath` a dedicated parent directory. The service creates that directory with mode 0700 and stores SQLite state and the `receipts/` drop directory there. Keep `audit` true for the pilot.

Add the token to the login Keychain using the configured `tokenItem` and `keychainAccount`. Run the command from Terminal and enter the token at the hidden prompt. Replace the example account and service with the values in your config.

```sh
security add-generic-password -a orca-discord -s 'Orca Discord bridge token' -T /usr/bin/security -w
```

Generate the signing pair with the following command. It writes the public PEM at the default example path and copies the base64-encoded PKCS#8 private key to the clipboard. Adjust the path if you changed `publicKeyPath`. The command refuses to overwrite a pin.

```sh
node --input-type=module -e '
  import { generateKeyPairSync } from "node:crypto";
  import { writeFileSync } from "node:fs";
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(process.argv[1], publicKey.export({ type: "spki", format: "pem" }), { flag: "wx", mode: 0o600 });
  process.stdout.write(privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
' "$HOME/.orca/discord-bridge/public.pem" | pbcopy
```

Create the signing item the same way, using the configured `signingKeyItem` and the same account. Paste the generated key at the hidden password prompt and clear the clipboard with `pbcopy </dev/null`. Keep the login Keychain unlocked while the service runs.

### Upgrading an existing installation

Older configs omit `keychainAccount`. The bridge uses the macOS username when that field is absent. If you followed the original example and saved both entries under `orca-discord`, set `"keychainAccount": "orca-discord"` explicitly. Remove the old `keychainReader` field.

With the bridge stopped, check that `/usr/bin/security find-generic-password -w -a ACCOUNT -s SERVICE ~/Library/Keychains/login.keychain-db >/dev/null` succeeds for both configured services. If the original custom reader’s access rules prevent this, use Keychain Access to copy the existing value and create a fresh item under a new service name with `security add-generic-password -a ACCOUNT -s NEW_SERVICE -T /usr/bin/security -w`. Paste at the hidden prompt, clear the clipboard, and update the corresponding service field in the config. Keep the existing signing value and public pin together. At startup the bridge checks that the private key matches the pin before accepting requests.

For an interactive smoke test, run `node src/service.ts`. The service and CLI read `~/.orca/discord-bridge/config.json` by default. Set `ORCA_DISCORD_CONFIG` to override that path. For a LaunchAgent under `~/Library/LaunchAgents`, use an absolute Node path and absolute `src/service.ts` path in `ProgramArguments`. Set `ORCA_DISCORD_CONFIG` in `EnvironmentVariables` to the absolute config path. Use a unique label, `RunAtLoad`, and `KeepAlive`. Stop the interactive instance before loading the LaunchAgent. Bootstrap the plist in the logged-in user's `gui/$(id -u)` domain.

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
| Service restarts or Discord login fails | Check the LaunchAgent log, the configured Keychain account and service names, and whether the login Keychain is unlocked. |
| Connected to Discord but unable to post | Check the bot’s guild installation, the channel ID, and the channel’s View Channel, Send Messages and Embed Links overrides. |
| Card command rejects an item | Check that the local Orca item still has a pending ask and that its question fits on one card. |
| Receipt mail is delayed | Look in the socket directory’s `receipts/` folder and check the service log for delivery retries. |
| Receipt verification is rejected | Check expiry, the pinned public key, the pending ask revision and whether the receipt has already been consumed. |

Run `npm run check` to typecheck and run the receipt and card-binding tests.
