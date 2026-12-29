import AppKit

/// Answers when the server (Caddy, say) asks who is there: from memory, from the keychain, or by asking you.
@MainActor
final class SignIn {
    typealias Answer = @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void

    private weak var window: NSWindow?
    private var known: (server: Server, credential: URLCredential)?
    private var waiting: [Answer] = [] // (a page asks for many files at once: one question for all of them)
    private(set) var turnedDown = false

    init(window: NSWindow) { self.window = window }

    func startOver() { turnedDown = false }

    func answer(_ challenge: URLAuthenticationChallenge, for server: Server?, _ reply: @escaping Answer) {
        let space = challenge.protectionSpace
        guard [NSURLAuthenticationMethodHTTPBasic, NSURLAuthenticationMethodHTTPDigest, NSURLAuthenticationMethodDefault].contains(space.authenticationMethod),
              let server, server.holds(space) else { return reply(.performDefaultHandling, nil) }
        if known?.server != server { known = Keychain.load(server).map { (server, $0) } }
        if let credential = known?.credential {
            // (refused, but meanwhile you gave another one: try that)
            let failed = challenge.previousFailureCount > 0
            let same = challenge.proposedCredential.map { $0.user == credential.user && $0.password == credential.password } ?? true
            if !failed || (!same && challenge.previousFailureCount < 3) { return reply(.useCredential, credential) }
        }
        if turnedDown { return reply(.cancelAuthenticationChallenge, nil) }
        waiting.append(reply)
        if waiting.count == 1 { ask(server, again: challenge.previousFailureCount > 0) }
    }

    private func ask(_ server: Server, again: Bool) {
        guard let window else { return done(nil) }
        let alert = NSAlert()
        alert.icon = appIcon
        alert.messageText = again ? T("That name or password isn’t right", "Die naam of dat wachtwoord klopt niet") : T("Sign in to your Folio", "Meld je aan bij je Folio")
        alert.informativeText = server.host
        let name = NSTextField(string: known?.credential.user ?? "")
        name.placeholderString = T("Name", "Naam")
        name.contentType = .username
        let password = NSSecureTextField(string: "")
        password.placeholderString = T("Password", "Wachtwoord")
        password.contentType = .password
        let keep = NSButton(checkboxWithTitle: T("Keep in the keychain", "Bewaar in de sleutelhanger"), target: nil, action: nil)
        keep.state = .on
        let form = NSStackView(views: [name, password, keep])
        form.orientation = .vertical
        form.alignment = .leading
        form.spacing = 8
        for field in [name, password] { field.widthAnchor.constraint(equalToConstant: 240).isActive = true }
        form.frame = NSRect(origin: .zero, size: form.fittingSize)
        alert.accessoryView = form
        alert.addButton(withTitle: T("Sign In", "Meld aan"))
        alert.addButton(withTitle: T("Cancel", "Annuleer"))
        alert.layout()
        alert.window.initialFirstResponder = name.stringValue.isEmpty ? name : password
        name.nextKeyView = password
        alert.beginSheetModal(for: window) { [self] response in
            guard response == .alertFirstButtonReturn else { return done(nil) }
            let credential = URLCredential(user: name.stringValue, password: password.stringValue, persistence: .forSession)
            known = (server, credential)
            if keep.state == .on { Keychain.save(credential, for: server) } else { Keychain.forget(server) }
            done(credential)
        }
    }

    private func done(_ credential: URLCredential?) {
        turnedDown = credential == nil
        let all = waiting
        waiting = []
        for reply in all { reply(credential == nil ? .cancelAuthenticationChallenge : .useCredential, credential) }
    }
}
