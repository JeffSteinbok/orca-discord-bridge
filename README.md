# Orca Discord Bridge

A small macOS service that posts Orca task notices and approval cards to one Discord channel. The configured owner can select **Approve** or **Hold** once per card, within 30 minutes. **Other** opens the Orca item in a browser. The service receives button events via the Discord Gateway and uses a local Unix socket for posts. It requires no public URL or model.

## Trust model

Run the service and Orca as the same trusted macOS user. The login Keychain limits password access to the dedicated Keychain reader executable. The macOS user can invoke that reader and change the bridge code, config, pinned public key or SQLite state, so the bridge provides no isolation from other processes running under that user. The socket, state and receipt directory are private to that user. Discord status mail is a wake-up hint. Run the verifier before acting. It checks the signed server, item, ask event ID, and text hash against the current pending ask. The verifier consumes a receipt on successful verification, even in audit mode. It does not write a native Orca answer.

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

Use Node.js 24.4 or newer, macOS Command Line Tools, and a working local Orca CLI.

```sh
npm ci
npm run check
swiftc keychain-reader.swift -o keychain-reader
codesign --force --sign - --identifier local.orca-discord.keychain-reader ./keychain-reader
install -d -m 700 "$HOME/.orca/discord-bridge"
cp config.example.json "$HOME/.orca/discord-bridge/config.json"
chmod 600 "$HOME/.orca/discord-bridge/config.json"
export ORCA_DISCORD_CONFIG="$HOME/.orca/discord-bridge/config.json"
```

Edit the config with your IDs, Keychain item names, and absolute paths. Give `socketPath` a dedicated parent directory. The service creates that directory with mode 0700 and stores SQLite state and the `receipts/` drop directory there. Keep `audit` true for the pilot.

Open **Keychain Access**, select the **login** keychain, then use **File → New Password Item**. For **Keychain Item Name**, enter the exact `tokenItem` from your config, use `orca-discord` for **Account Name**, and paste the token as the password. Double-click the resulting item and open **Access Control**. Select **Confirm before allowing access**, leave **Ask for Keychain password** unchecked, and add the compiled `keychain-reader` as the only app in the always-allow list. Use **Cmd-Shift-G** in the file picker to reach its full path. Save changes. [Apple Keychain ACLs](https://developer.apple.com/documentation/security/access-control-lists)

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

Create a second login Keychain password item named exactly `signingKeyItem` and paste the generated key into its password field. Apply the same **Access Control** settings, then clear the clipboard with `pbcopy </dev/null`. Keep the login keychain unlocked while the service runs. The reader fails without prompting if the item is unavailable. Rebuilding the reader may require reauthorizing it in both items.

For an interactive smoke test, run `node src/service.ts` with `ORCA_DISCORD_CONFIG` set. For a LaunchAgent under `~/Library/LaunchAgents`, use an absolute Node path and absolute `src/service.ts` path in `ProgramArguments`. Set `ORCA_DISCORD_CONFIG` in `EnvironmentVariables` to the absolute config path. Use a unique label, `RunAtLoad`, and `KeepAlive`. Stop the interactive instance before loading the LaunchAgent. Bootstrap the plist in the logged-in user's `gui/$(id -u)` domain.

## CLI and Orca handoff

Add `src/cli.ts` to PATH via an executable symlink called `orca-discord`, or invoke `node src/cli.ts` directly. The CLI uses the same config environment variable as the service.

```sh
orca-discord post 'Started item #42 — review service setup'
orca-discord card ./card.json
orca-discord verify /absolute/path/to/receipts/REQUEST_ID.json
```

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

Use `orca bot item show 42 --environment local --json` to get `result.item.question.eventId` and `result.item.question.text`. Supply those as `askEventId` and `ask` and use an HTTPS URL that opens the item on the owner's Discord client. Use this for single Approve/Hold asks. In an audit pilot, use a scratch item and try both an owner and non-owner account. The bridge writes the signed receipt locally, sends status mail containing its path to the item's Orca chat, and updates the card. Interrupted status delivery retries until expiry, and duplicate mail can occur.

On receipt, run `verify` and read the JSON output. The verifier reads the current pending ask from local Orca and rejects a receipt if the server, item, revision, or text hash differs, even when a replacement uses identical wording. It records the request ID in SQLite before returning the decision. The Orca read and the bridge's SQLite insert are separate operations. An action that can race an Orca ask change must enforce the reported revision when applying the decision. Audit decisions are observational. In an enabled approval workflow only a verified `approve` with `audit: false` can grant approval for the matching pending ask. Use native Orca for answering or replacing the ask. Preserve the local state across restarts to retain replay protection, and stop the bridge before rotating its signing key.
