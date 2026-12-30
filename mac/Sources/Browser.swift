import AppKit
import WebKit

/// The window with Folio in it.
@MainActor
final class Browser: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    /// What the page last said about itself (bridge.js).
    struct State {
        var mode = ""
        var on: Set<String> = []
        var off: Set<String> = []
    }

    let window: NSWindow
    let web: WKWebView
    let welcome = Welcome()
    private(set) var state: State? // nil: there is no Folio yet
    private var server = Server.saved
    private let signIn: SignIn
    private var toOpen: [URL] = [] // books from Finder that wait for Folio
    private var answer: [URL]? // … and those it is about to ask for
    private var watch: NSKeyValueObservation?

    override init() {
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "Version/18.0 Safari/605.1.15 FolioMac"
        let bridge = Bundle.main.url(forResource: "bridge", withExtension: "js").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
        config.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        #if SELFTEST
        if let first = ProcessInfo.processInfo.environment["FIRST"].flatMap({ try? String(contentsOfFile: $0, encoding: .utf8) }) {
            config.userContentController.addUserScript(WKUserScript(source: first, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        #endif
        web = WKWebView(frame: .zero, configuration: config)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        signIn = SignIn(window: window)
        super.init()
        config.userContentController.add(self, name: "folio")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isInspectable = true
        window.title = "Folio"
        window.contentMinSize = NSSize(width: 560, height: 420)
        window.titlebarAppearsTransparent = true // (it takes the colour of the room)
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenPrimary]
        window.tabbingMode = .disallowed
        window.delegate = self
        let content = NSView()
        window.contentView = content
        for view in [web, welcome] as [NSView] {
            view.frame = content.bounds
            view.autoresizingMask = [.width, .height]
            content.addSubview(view)
        }
        window.center()
        window.setFrameAutosaveName("Folio")
        watch = web.observe(\.themeColor) { [weak self] _, _ in MainActor.assumeIsolated { self?.paint() } }
        welcome.onGo = { [weak self] in self?.go(to: $0) }
        welcome.onBack = { [weak self] in self?.showWeb() }
    }

    func start() {
        window.makeKeyAndOrderFront(nil)
        if server == nil { askForServer() } else { load() }
    }

    // ------------------------------------------------------------------ to the server
    func askForServer() {
        welcome.show(server, canGoBack: state != nil)
        showWelcome()
        window.makeFirstResponder(welcome.address)
    }

    func go(to other: Server) {
        server = other
        Server.saved = other
        load()
    }

    func load() {
        guard let server else { return askForServer() }
        signIn.startOver()
        state = nil
        showWeb()
        web.load(URLRequest(url: server.url, cachePolicy: .reloadRevalidatingCacheData))
    }

    private func showWeb() {
        welcome.isHidden = true
        web.isHidden = false
        window.makeFirstResponder(web)
        paint()
    }

    private func showWelcome() {
        welcome.isHidden = false
        web.isHidden = true
        paint()
    }

    private func fail(_ why: String) {
        state = nil
        window.title = "Folio"
        welcome.show(server, trouble: why)
        showWelcome()
    }

    /// The title bar has the colour of the wall, and its letters can be read on it.
    private func paint() {
        guard welcome.isHidden, let colour = web.themeColor?.usingColorSpace(.sRGB) else {
            window.backgroundColor = .windowBackgroundColor
            window.appearance = nil
            return
        }
        window.backgroundColor = colour
        let light = 0.2126 * colour.redComponent + 0.7152 * colour.greenComponent + 0.0722 * colour.blueComponent
        let name: NSAppearance.Name = light < 0.45 ? .darkAqua : .aqua
        if window.appearance?.name != name { window.appearance = NSAppearance(named: name) }
    }

    // ------------------------------------------------------------------ the page
    /// A command of the menus. `otherwise`: what to do if it isn't one for Folio just now.
    func run(_ command: String, otherwise: (() -> Void)? = nil) {
        guard state != nil else { otherwise?(); return }
        web.evaluateJavaScript("folioMac.run('\(command)')") { done, _ in
            if done as? Bool != true { otherwise?() }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, server?.holds(message.frameInfo.request.url) == true, let said = message.body as? [String: Any] else { return }
        state = State(mode: said["mode"] as? String ?? "", on: Set(said["on"] as? [String] ?? []), off: Set(said["off"] as? [String] ?? []))
        let title = said["title"] as? String ?? ""
        window.title = title.isEmpty ? "Folio" : title
        handOver()
    }

    /// Books from Finder, or dropped on the icon in the Dock.
    func open(_ files: [URL]) {
        toOpen += files
        window.makeKeyAndOrderFront(nil)
        handOver()
    }

    private func handOver() {
        guard state != nil, answer == nil, !toOpen.isEmpty else { return }
        let files = toOpen
        toOpen = []
        answer = files
        let one = files.count == 1 ? files[0].lastPathComponent.precomposedStringWithCanonicalMapping : nil
        web.callAsyncJavaScript("folioMac.take(name)", arguments: ["name": (one as Any?) ?? NSNull()], in: nil, in: .page)
        // (never asked for: then a later + must not get them)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self, self.answer == files else { return }
            self.answer = nil
            self.handOver()
        }
    }

    func rest(_ done: @escaping () -> Void) {
        guard state != nil else { return done() }
        var once: (() -> Void)? = done
        let finish = { once?(); once = nil }
        web.callAsyncJavaScript("await folioMac.rest()", arguments: [:], in: nil, in: .page) { _ in finish() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish() }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil) // (it is all there is; what was just written is saved on the way)
        return false
    }

    // ------------------------------------------------------------------ WKUIDelegate
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        if let files = answer {
            answer = nil
            completionHandler(files)
            return handOver()
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["http", "https"].contains(url.scheme) { NSWorkspace.shared.open(url) }
        return nil
    }

    // ------------------------------------------------------------------ WKNavigationDelegate
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        signIn.answer(challenge, for: server, completionHandler)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        let clicked = action.navigationType == .linkActivated
        if ["http", "https", "about", "blob", "data"].contains(url.scheme?.lowercased() ?? "") {
            // a link away from Folio goes to your browser (a sign-in page of your own may lead where it wants)
            let away = clicked && action.targetFrame?.isMainFrame != false && server?.holds(webView.url) == true && server?.holds(url) != true
            if away { NSWorkspace.shared.open(url) }
            return decisionHandler(away ? .cancel : .allow)
        }
        // "Open in Zotero", a mail address
        if clicked, ["zotero", "mailto"].contains(url.scheme?.lowercased() ?? "") { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        let status = (response.response as? HTTPURLResponse)?.statusCode ?? 200
        if response.isForMainFrame, status >= 400 {
            decisionHandler(.cancel)
            return fail(status == 401 ? T("You are not signed in.", "Je bent niet aangemeld.") : T("The server answered with error \(status).", "De server antwoordde met fout \(status)."))
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { state = nil }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        let error = error as NSError
        #if SELFTEST
        print("     error \(error.domain) \(error.code): \(error.localizedDescription)")
        fflush(stdout)
        #endif
        if error.domain == NSURLErrorDomain, [NSURLErrorCancelled, NSURLErrorUserCancelledAuthentication].contains(error.code) {
            if signIn.turnedDown { fail(T("You are not signed in.", "Je bent niet aangemeld.")) }
            return
        }
        if error.domain == "WebKitErrorDomain", error.code == 102 { return } // (turned away above, or a download)
        fail(error.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    // ------------------------------------------------------------------ files Folio makes: exports, backups
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        #if SELFTEST
        if let dir = ProcessInfo.processInfo.environment["SAVE_TO"] { return completionHandler(URL(fileURLWithPath: dir).appendingPathComponent(suggestedFilename)) }
        #endif
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { answer in
            guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
            try? FileManager.default.removeItem(at: url) // (the panel asked if it may be replaced)
            completionHandler(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        NSAlert(error: error).beginSheetModal(for: window)
    }
}
