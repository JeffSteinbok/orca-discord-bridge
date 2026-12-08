# Install Orca Discord Bridge

Install Node.js 24.4+ and Orca on Linux or macOS. Check out a version tag, such as `v0.2.0`, then run `npm ci` and `npm run check`. To roll back code, select the previous known-good tag, reinstall its dependencies with `npm ci`, and reload only the bridge service.

## Discord Developer Portal

1. Open the [Discord Developer Portal](https://discord.com/developers/applications), click **New Application**, and name the app. In **General Information**, copy the **Application ID** and leave **Interactions Endpoint URL** blank.
2. Open **Bot**. Use **Reset Token** to obtain the bot token and store it using your chosen secret source. Leave **Presence Intent**, **Server Members Intent** and **Requires OAuth2 Code Grant** off. The service requests Guilds, Guild Messages, and Direct Messages. Leave **Message Content Intent** off for the default mention-based forwarding. To use `requireMention: false`, enable **Message Content Intent** here on the **Bot** tab. The bridge requests it only in that mode and exits with a setup error if Discord rejects it. [Discord Gateway intents](https://docs.discord.com/developers/events/gateway#message-content-intent)
3. In **Installation**, enable **Guild Install** only. To use the explicit URL below, set **Install Link** to **None**. Turn **Public Bot** off if only the app owner needs to install it. As the app owner with **Manage Server** on the target server, open this URL with the application ID substituted:

   ```text
   https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot&permissions=274877992000
   ```

   The permission mask grants **View Channel**, **Send Messages**, **Embed Links**, **Read Message History**, **Add Reactions**, and **Send Messages in Threads**. The acknowledgment uses **Add Reactions** and **Read Message History**. Channel and thread replies use their respective send permissions. Message buttons and updates to the bridge’s own approval cards require no additional permissions. Select the target server and authorize the bot. Use member-specific channel or category overrides to restrict access to the intended channel and deny **View Channel** elsewhere. [Discord permission bits](https://docs.discord.com/developers/topics/permissions)
4. In Discord, enable **User Settings → Advanced → Developer Mode**. For channel delivery, right-click the target channel and select **Copy Channel ID**. Right-click the owner's account and select **Copy User ID**. Use those IDs as strings in the config.

## Configuration

The service and CLI read `~/.orca/discord-bridge/config.json` by default. Set `ORCA_DISCORD_CONFIG` to override that path in both.

```sh
install -d -m 700 "$HOME/.orca/discord-bridge"
cp config.example.json "$HOME/.orca/discord-bridge/config.json"
chmod 600 "$HOME/.orca/discord-bridge/config.json"
```

| Setting | Purpose |
| --- | --- |
| `delivery` | `"channel"` (default) sends notices and cards to the guild. `"dm"` sends them to the owner. |
| `channelId` | Discord text channel ID, required for channel delivery |
| `requireMention` | Defaults to `true`. Set to `false` to forward every new owner message in the configured channel and its threads. Requires **Message Content Intent** on the app’s **Bot** tab. |
| `ackEmoji` | Discord reaction string, defaults to `👀`. The bridge leaves it on the forwarded message. |
| `typingTimeoutSeconds` | Whole seconds to refresh typing after the latest successful forward in a destination. Defaults to `180`. A successful `reply`, `post`, or `dm` in that destination stops the refreshes. |
| `ownerId` | Discord user ID for DM delivery, inbound DMs and guild messages, and card decisions |
| `receiptRetentionDays` | Whole days to keep expired cards and receipts. Defaults to `90`. The bridge prunes local state daily. |
| `cardLifetimeHours` | Card and receipt lifetime in hours. Defaults to `0.5` (30 minutes). Must be greater than `0` and at most `336` (14 days). |
| `botAddress` | Orca bot address for receipt status mail and owner DM or guild questions, such as `bot:<id>` |
| `tokenSource`, `signingKeySource` | Sources for the Discord token and base64-encoded PKCS#8 Ed25519 private key |
| `socketPath` | Absolute path to the local Unix socket, up to 103 bytes on macOS or 107 bytes on Linux |
| `publicKeyPath`, `orcaPath` | Absolute paths to the pinned Ed25519 public key and Orca CLI |
| `audit` | Start with `true` to record audit-only decisions |

Edit the config with your IDs and absolute paths. Give `socketPath` a dedicated parent directory. The service creates it with mode 0700 and stores SQLite state and the `receipts/` directory there.

Lowering `cardLifetimeHours` can cause clicks on existing cards and verification of existing receipts to be rejected if they exceed the new lifetime. Repost affected cards to request a new decision.

To receive guild messages and reply in place, set `channelId` even if outbound delivery defaults to DMs. Grant the bot the listed permissions in that channel. For private threads, add the bot to the thread. Ask the owner to send a short question with an @mention if required. Check for the acknowledgment reaction, typing indicator, and Orca question.

For DM delivery, allow direct messages between the configured owner and the bot. After switching delivery modes, restart the bridge and use `orca-discord post --text "Bridge delivery check"` to verify the destination.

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

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Service restarts or Discord login fails | Check the bridge log and whether the configured secret sources are accessible in its runtime environment. |
| Connected to Discord but unable to post | Check the bot’s guild installation, the channel ID, and the channel’s View Channel, Send Messages and Embed Links overrides. |
| Card command rejects an item | Check that the local Orca item still has a pending ask and that its question fits on one card. |
| Receipt mail is delayed | Look in the socket directory’s `receipts/` folder and check the service log for delivery retries. |
| A card is still waiting after successful verification | Make sure the bridge is running and can edit the original card. It retries the update from local state. |
| Receipt verification is rejected | Check expiry, the pinned public key, the pending ask revision and whether the receipt has already been consumed. |

Run `npm run check` to typecheck and run the receipt and card-binding tests.
