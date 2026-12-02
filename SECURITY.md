# Security

Report suspected vulnerabilities through GitHub’s private vulnerability reporting if it is enabled for this repository, or contact the maintainer privately. Keep bot tokens, private keys, receipts and private Orca questions out of public reports.

Run Orca and the bridge as the same trusted macOS user. That account controls the login Keychain, signing pin, code and SQLite state. The bridge uses owner-only permissions for the local socket, receipts and state directory. Give the Discord app access to its configured channel and keep the login Keychain items outside the checkout.

Orca status mail identifies a receipt file. Verify the signed file locally with the pinned key while the matching ask is pending. Audit receipts record observations. An authoritative workflow requires a verified non-audit Approve for the current ask revision and must enforce that revision when applying the decision. See the README for the full trust model.
