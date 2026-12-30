import Foundation
import Security

/// Where your Folio is. It is asked for once and kept in the preferences on this Mac: it stands nowhere in the code.
struct Server: Equatable {
    let url: URL

    /// What someone types: "folio.example.com", or a whole address. Nil: it can't be one.
    init?(typed: String) {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, var parts = URLComponents(string: text.contains("://") ? text : "https://" + text),
              let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        // (your password goes along with every request: never in the open)
        guard scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return nil }
        parts.scheme = scheme
        parts.host = host
        parts.user = nil
        parts.password = nil
        parts.query = nil
        parts.fragment = nil
        if parts.path.hasSuffix("/index.html") { parts.path.removeLast("index.html".count) }
        if !parts.path.hasSuffix("/") { parts.path += "/" }
        guard let url = parts.url else { return nil }
        self.url = url
    }

    static var saved: Server? {
        get { UserDefaults.standard.string(forKey: "server").flatMap(Server.init(typed:)) }
        set { UserDefaults.standard.set(newValue?.url.absoluteString, forKey: "server") }
    }

    var host: String { url.host ?? "" }
    var port: Int { url.port ?? (url.scheme == "http" ? 80 : 443) }

    func holds(_ other: URL?) -> Bool {
        guard let other, let scheme = other.scheme?.lowercased(), scheme == url.scheme else { return false }
        return other.host?.lowercased() == host && (other.port ?? (scheme == "http" ? 80 : 443)) == port
    }

    func holds(_ space: URLProtectionSpace) -> Bool {
        !space.isProxy() && space.host.lowercased() == host && space.port == port && space.protocol == url.scheme
    }
}

/// The sign-in for that server, in the keychain of this Mac.
enum Keychain {
    private static func query(_ server: Server) -> [CFString: Any] {
        [kSecClass: kSecClassInternetPassword, kSecAttrServer: server.host, kSecAttrPort: server.port, kSecAttrLabel: "Folio (\(server.host))"]
    }

    static func load(_ server: Server) -> URLCredential? {
        var q = query(server)
        q[kSecReturnAttributes] = true
        q[kSecReturnData] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess, let item = found as? [CFString: Any],
              let user = item[kSecAttrAccount] as? String, let data = item[kSecValueData] as? Data,
              let password = String(data: data, encoding: .utf8) else { return nil }
        return URLCredential(user: user, password: password, persistence: .forSession)
    }

    @discardableResult
    static func save(_ credential: URLCredential, for server: Server) -> Bool {
        forget(server)
        var q = query(server)
        q[kSecAttrAccount] = credential.user ?? ""
        q[kSecValueData] = Data((credential.password ?? "").utf8)
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    static func forget(_ server: Server) {
        SecItemDelete(query(server) as CFDictionary)
    }
}
