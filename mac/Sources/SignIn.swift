import AppKit

/// Answers when the server (Caddy, say) asks who is there: from memory, from the keychain, or by asking you.
@MainActor
final class SignIn: NSObject {
    typealias Answer = @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void

    private weak var window: NSWindow?
    private var known: (server: Server, credential: URLCredential)?
    private var waiting: [Answer] = [] // (a page asks for many files at once: one question for all of them)
    private(set) var turnedDown = false

    init(window: NSWindow) {
        self.window = window
        super.init()
    }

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
        let title = NSTextField(labelWithString: again ? T("That name or password isn’t right", "Die naam of dat wachtwoord klopt niet") : T("Sign in to your Folio", "Meld je aan bij je Folio"))
        title.font = .boldSystemFont(ofSize: NSFont.systemFontSize)
        let host = NSTextField(labelWithString: server.host)
        host.textColor = .secondaryLabelColor
        let name = NSTextField(string: known?.credential.user ?? "")
        name.placeholderString = T("Name", "Naam")
        name.setAccessibilityLabel(name.placeholderString)
        name.contentType = .username
        let password = NSSecureTextField(string: "")
        password.placeholderString = T("Password", "Wachtwoord")
        password.setAccessibilityLabel(password.placeholderString)
        password.contentType = .password
        let keep = NSButton(checkboxWithTitle: T("Keep in the keychain", "Bewaar in de sleutelhanger"), target: nil, action: nil)
        keep.state = .on
        let cancel = NSButton(title: T("Cancel", "Annuleer"), target: self, action: #selector(turnDown))
        cancel.keyEquivalent = "\u{1b}"
        let go = NSButton(title: T("Sign In", "Meld aan"), target: self, action: #selector(signIn))
        go.keyEquivalent = "\r"
        let icon = NSImageView(image: appIcon)
        icon.setAccessibilityElement(false)
        let form = NSStackView(views: [icon, title, host, name, password, keep, NSStackView(views: [cancel, go])])
        form.orientation = .vertical
        form.spacing = 10
        form.translatesAutoresizingMaskIntoConstraints = false
        let around = NSView()
        around.addSubview(form)
        NSLayoutConstraint.activate([
            form.topAnchor.constraint(equalTo: around.topAnchor, constant: 22), form.bottomAnchor.constraint(equalTo: around.bottomAnchor, constant: -22),
            form.leadingAnchor.constraint(equalTo: around.leadingAnchor, constant: 28), form.trailingAnchor.constraint(equalTo: around.trailingAnchor, constant: -28),
        ])
        form.setCustomSpacing(4, after: title)
        form.setCustomSpacing(16, after: host)
        form.setCustomSpacing(18, after: keep)
        for field in [name, password] { field.widthAnchor.constraint(equalToConstant: 260).isActive = true }
        for side in [icon.widthAnchor, icon.heightAnchor] { side.constraint(equalToConstant: 64).isActive = true }
        let sheet = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        sheet.isReleasedWhenClosed = false
        sheet.contentView = around
        sheet.setContentSize(around.fittingSize)
        sheet.defaultButtonCell = go.cell as? NSButtonCell
        sheet.initialFirstResponder = name.stringValue.isEmpty ? name : password
        name.nextKeyView = password
        window.beginSheet(sheet) { [self] response in
            guard response == .OK else { return done(nil) }
            let credential = URLCredential(user: name.stringValue, password: password.stringValue, persistence: .forSession)
            known = (server, credential)
            if keep.state == .on { Keychain.save(credential, for: server) } else { Keychain.forget(server) }
            done(credential)
        }
    }

    @objc private func signIn(_ sender: NSButton) { close(sender, .OK) }
    @objc private func turnDown(_ sender: NSButton) { close(sender, .cancel) }

    private func close(_ sender: NSButton, _ answer: NSApplication.ModalResponse) {
        guard let sheet = sender.window else { return }
        window?.endSheet(sheet, returnCode: answer)
        sheet.orderOut(nil)
    }

    private func done(_ credential: URLCredential?) {
        turnedDown = credential == nil
        let all = waiting
        waiting = []
        for reply in all { reply(credential == nil ? .cancelAuthenticationChallenge : .useCredential, credential) }
    }
}
