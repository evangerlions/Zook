import Foundation
import Security

guard CommandLine.arguments.count == 4 else { exit(2) }
let command = CommandLine.arguments[1]
let service = CommandLine.arguments[2]
let account = CommandLine.arguments[3]
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account
]
var status: OSStatus
switch command {
case "read":
    var attributes = query
    attributes[kSecReturnData as String] = true
    attributes[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    status = SecItemCopyMatching(attributes as CFDictionary, &item)
    if status == errSecItemNotFound { exit(3) }
    if status == errSecSuccess, let data = item as? Data {
        FileHandle.standardOutput.write(data)
    }
case "write":
    let value = FileHandle.standardInput.readDataToEndOfFile()
    guard !value.isEmpty else { exit(2) }
    status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: value] as CFDictionary)
    if status == errSecItemNotFound {
        var attributes = query
        attributes[kSecValueData as String] = value
        status = SecItemAdd(attributes as CFDictionary, nil)
    }
case "clear":
    status = SecItemDelete(query as CFDictionary)
    if status == errSecItemNotFound { exit(0) }
default:
    exit(2)
}
if status != errSecSuccess {
    FileHandle.standardError.write(Data("Keychain error \(status)\n".utf8))
    exit(1)
}
