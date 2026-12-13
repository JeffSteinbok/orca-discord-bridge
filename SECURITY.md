# Security

To report a vulnerability privately, open this repository’s **Security** tab on GitHub
and select [Report a vulnerability](https://github.com/JeffSteinbok/orca-discord-bridge/security/advisories/new).
Do not disclose vulnerabilities in public issues.

Keep bot tokens, private keys, receipts and private Orca questions out of public reports.

Run Orca and the bridge as the same trusted user. The bridge's secrets must be readable only by that user. The bridge provides no isolation from other processes running as that user, which can also change the signing pin, code and SQLite state. The bridge uses owner-only permissions for the local socket, receipts and state directory. Give the Discord app access to its configured channel and keep secrets outside the checkout.

Orca status mail identifies a receipt file. Verify the signed file locally with the pinned key while the matching ask is pending. Audit receipts record observations. An authoritative workflow requires a verified non-audit Approve for the current ask revision and must enforce that revision when applying the decision. See the README for the full trust model.

The bridge prunes local cards and receipt files daily after 90 days past expiry by default. Set `receiptRetentionDays` to change the window. Delivered verification feedback follows the same window. Replay markers are kept so a clock correction cannot make an already used receipt verifiable again. Discord messages and backups have their own retention.
