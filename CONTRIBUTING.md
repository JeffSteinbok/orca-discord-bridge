# Contributing

Use Node.js 24.4 or newer. Run `npm ci` and `npm run check` before opening a pull request against `main`. CI runs the TypeScript check and tests on Linux. Keychain and LaunchAgent smoke tests require macOS.

For changes to the Discord or Orca integration, use an audit-mode scratch item and record which paths you tested in the pull request. Keep tokens, signing keys and receipt files out of commits and test output. See [SECURITY.md](SECURITY.md) for private reporting.
