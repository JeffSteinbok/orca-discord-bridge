import Foundation
import Security

// Deliberately use the file-based login keychain and its application ACL.
guard CommandLine.arguments.count == 2 else { exit(64) }
SecKeychainSetUserInteractionAllowed(false)
let path = NSHomeDirectory() + "/Library/Keychains/login.keychain-db"
var keychain: SecKeychain?
guard SecKeychainOpen(path, &keychain) == errSecSuccess, let keychain else {
    fputs("Cannot open login keychain\n", stderr)
    exit(1)
}
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: CommandLine.arguments[1],
    kSecAttrAccount as String: "orca-discord",
    kSecMatchSearchList as String: [keychain],
    kSecMatchLimit as String: kSecMatchLimitOne,
    kSecReturnData as String: true
]
var result: CFTypeRef?
let status = SecItemCopyMatching(query as CFDictionary, &result)
guard status == errSecSuccess, let data = result as? Data else {
    fputs("Keychain read failed (\(status))\n", stderr)
    exit(1)
}
FileHandle.standardOutput.write(data)
