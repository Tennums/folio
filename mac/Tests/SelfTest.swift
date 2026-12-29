// Only in the app that mac/Tests/run.sh builds: goes through it the way a person would, against a server on this machine.
import AppKit
import WebKit

@MainActor
final class SelfTest {
    private let app: App
    private var browser: Browser { app.browser }
    private let env = ProcessInfo.processInfo.environment
    private var failed = 0

    init(_ app: App) { self.app = app }

    func start() {
        Self.guardIt()
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            do {
                if env["PART"] == "2" { try await again() } else if env["PART"] == "3" { try await alone() } else { try await first() }
            } catch {
                failed += 1
                say("FAIL stopped: \(error)")
                say("     at \(browser.web.url?.absoluteString ?? "-"), loading \(browser.web.isLoading) \(browser.web.estimatedProgress), sheet \(browser.window.attachedSheet != nil), \(String(describing: browser.state))")
                look("WebContent")
                await picture("stopped")
                exit(1)
            }
            if failed > 0 { exit(1) }
            NSApp.terminate(nil) // (the way out is tried as well)
        }
    }

    /// Whatever hangs, the main thread as well, is said and ended: with where it hangs.
    private nonisolated static func guardIt() {
        final class Beat: @unchecked Sendable { var last = Date() }
        let beat = Beat()
        let begun = Date()
        Thread.detachNewThread {
            while true {
                DispatchQueue.main.async { beat.last = Date() }
                Thread.sleep(forTimeInterval: 1)
                let stuck = Date().timeIntervalSince(beat.last) > 20
                guard stuck || Date().timeIntervalSince(begun) > 240 else { continue }
                print(stuck ? "FAIL the app hangs" : "FAIL it took too long")
                fflush(stdout)
                let look = Process()
                look.executableURL = URL(fileURLWithPath: "/bin/sh")
                look.arguments = ["-c", "sample \(getpid()) 1 -mayDie 2>/dev/null | grep -A110 'Call graph' | grep -E 'in Folio|in AppKit|in IconS|in WebKit' | tail -25 | cut -c1-260"]
                try? look.run()
                look.waitUntilExit()
                _exit(1)
            }
        }
    }

    /// What the process that runs the page is doing.
    private func look(_ process: String) {
        let sample = Process()
        sample.executableURL = URL(fileURLWithPath: "/bin/sh")
        sample.arguments = ["-c", "sudo -n sample com.apple.WebKit.\(process) 1 -mayDie 2>/dev/null | grep -A130 'Call graph' | cut -c1-230 | tail -110"]
        try? sample.run()
        sample.waitUntilExit()
    }

    private struct TooLong: Error { let what: String }

    private func say(_ text: String) { FileHandle.standardOutput.write(Data((text + "\n").utf8)) }

    private func check(_ what: String, _ good: Bool, _ more: String = "") {
        if !good { failed += 1 }
        say("\(good ? "ok  " : "FAIL") \(what)\(more.isEmpty ? "" : ": " + more)")
    }

    private func wait(_ what: String, _ seconds: Double = 40, for good: () async -> Bool) async throws {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if await good() { return check(what, true) }
            try await Task.sleep(for: .milliseconds(150))
        }
        throw TooLong(what: what)
    }

    private func js(_ code: String) async -> Any? {
        do { return try await browser.web.callAsyncJavaScript(code, arguments: [:], in: nil, contentWorld: .page) } catch { say("     js: \(error)"); return nil }
    }

    private func picture(_ name: String) async {
        try? await Task.sleep(for: .seconds(1))
        guard let dir = env["PICTURES"], let id = Optional(browser.window.windowNumber) else { return }
        let shot = Process()
        shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        shot.arguments = ["-x", "-o", "-l\(id)", "\(dir)/\(name).png"]
        try? shot.run()
        for _ in 0..<50 where shot.isRunning { try? await Task.sleep(for: .milliseconds(100)) }
        if shot.isRunning { // (this Mac wants to be asked first)
            shot.terminate()
            say("     no picture of the window: \(name)")
        }
        if let image = try? await browser.web.takeSnapshot(configuration: nil), let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
            try? png.write(to: URL(fileURLWithPath: "\(dir)/\(name)-page.png"))
        }
    }

    private func all<V: NSView>(_ kind: V.Type, in view: NSView?) -> [V] {
        guard let view else { return [] }
        return (view as? V).map { [$0] } ?? view.subviews.flatMap { all(kind, in: $0) }
    }

    private func signIn(_ password: String) {
        guard let sheet = browser.window.attachedSheet else { return check("a sheet to sign in", false) }
        let fields = all(NSTextField.self, in: sheet.contentView).filter(\.isEditable)
        fields.first { !($0 is NSSecureTextField) }?.stringValue = "lezer"
        fields.first { $0 is NSSecureTextField }?.stringValue = password
        check("Return signs in", sheet.defaultButtonCell?.action?.description == "signIn:")
        let buttons = all(NSButton.self, in: sheet.contentView)
        buttons.first { $0.action?.description == "signIn:" }?.performClick(nil)
    }

    private func find(_ command: String, in menu: NSMenu) -> NSMenuItem? {
        for item in menu.items {
            if let sub = item.submenu, let found = find(command, in: sub) { return found }
            if let what = item.representedObject as? NSObject, item.action == #selector(App.command(_:)), app.name(of: what) == command, !item.isHidden { return item }
        }
        return nil
    }

    private func choose(_ command: String) {
        guard let item = find(command, in: NSApp.mainMenu!) else { return check("menu item \(command)", false) }
        guard app.validateMenuItem(item) else { return check("menu item \(command) can be chosen", false) }
        app.command(item)
    }

    private func key(_ chars: String, _ code: UInt16, _ mods: NSEvent.ModifierFlags) {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            if let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: mods, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: browser.window.windowNumber, context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false, keyCode: code) { NSApp.sendEvent(e) }
        }
    }

    private func leaf() async -> Int { await js("return folio.reader.s") as? Int ?? -1 }
    private func settled() async -> Bool { await js("return folio.reader.isOpen && folio.reader.phase === 'reading'") as? Bool ?? false }

    // ------------------------------------------------------------------ the first time
    private func first() async throws {
        for (typed, want) in [("folio.example.com", "https://folio.example.com/"), (" https://Folio.example.com/lezen?x=1 ", "https://folio.example.com/lezen/"), ("https://a:b@folio.example.com", "https://folio.example.com/"), ("http://localhost:8099", "http://localhost:8099/"), ("http://folio.example.com", nil), ("ftp://folio.example.com", nil), ("", nil)] as [(String, String?)] {
            check("address '\(typed)'", Server(typed: typed)?.url.absoluteString == want, Server(typed: typed)?.url.absoluteString ?? "none")
        }
        check("asks where Folio is", !browser.welcome.isHidden && browser.window.isVisible)
        await picture("1-adres")

        // a server that isn't there
        browser.welcome.address.stringValue = "http://localhost:8097"
        browser.welcome.submit()
        try await wait("says that a server can't be reached") { !browser.welcome.isHidden }
        await picture("2-onbereikbaar")

        browser.welcome.address.stringValue = env["SERVER"]!
        browser.welcome.submit()
        try await wait("asks to sign in") { browser.window.attachedSheet != nil }
        await picture("3-aanmelden")
        signIn("fout")
        try await Task.sleep(for: .seconds(1))
        try await wait("asks again after a wrong password") { browser.window.attachedSheet != nil }
        signIn("geheim")
        try await wait("Folio starts") { browser.state != nil }
        check("only one question", browser.window.attachedSheet == nil)
        say("     " + String(describing: await js("""
          const gl = document.createElement('canvas').getContext('webgl2');
          const info = window.drawn && gl.getExtension('WEBGL_debug_renderer_info');
          const room = await navigator.storage.estimate();
          return JSON.stringify({ secure: isSecureContext, worker: 'serviceWorker' in navigator, locks: !!navigator.locks, drawn: window.drawn, gl: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL), kept: await navigator.storage.persisted(), room, touch: folio.isTouch, ua: navigator.userAgent });
          """) ?? "-"))
        try await wait("the books of the NAS come", 90) { (await js("return folio.metas.length") as? Int ?? 0) > 0 }
        await picture("4-plank")

        // from Finder
        let files = env["FILES"]!.split(separator: ":").map { URL(fileURLWithPath: String($0)) }
        app.application(NSApp, open: [files[0]])
        try await wait("a PDF from Finder opens", 90) { await settled() }
        try await Task.sleep(for: .seconds(2))
        check("its title is in the title bar", browser.window.title.contains("Proefboek"), browser.window.title)
        await picture("5-boek")

        // the menus
        var at = await leaf()
        choose("next")
        try await wait("menu: next page") { await leaf() > at }
        try await Task.sleep(for: .seconds(1))
        at = await leaf()
        key(String(UnicodeScalar(NSRightArrowFunctionKey)!), 124, .command)
        try await wait("⌘→") { await leaf() > at }
        try await Task.sleep(for: .seconds(1))
        choose("bookmark")
        try await wait("menu: bookmark, with a tick") { browser.state?.on.contains("bookmark") == true }
        choose("pen")
        try await wait("menu: pen, with a tick") { browser.state?.on.contains("pen") == true }
        choose("pen")
        try await wait("the pen is put away") { browser.state?.on.contains("pen") == false }
        choose("bigger")
        choose("bigger")
        try await wait("menu: zoom in") { (await js("return folio.reader.zoomTarget") as? Double ?? 0) > 1.05 }
        let near = await js("return folio.reader.zoomTarget") as? Double ?? 0
        _ = await js("""
          const c = document.getElementById('stage');
          for (const [type, scale] of [['gesturestart', 1], ['gesturechange', 1.2], ['gesturechange', 1.5]]) c.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: 500, clientY: 400 }));
          """)
        try await wait("a pinch zooms") { (await js("return folio.reader.zoomTarget") as? Double ?? 0) > near * 1.2 }
        choose("fit")
        try await wait("menu: fit") { (await js("return folio.reader.zoomed") as? Bool) == false }
        key("f", 3, .command)
        try await wait("⌘F") { await js("return document.activeElement.type === 'search'") as? Bool ?? false }
        await picture("6-zoeken")
        key("k", 40, [])
        try await wait("a letter goes into the field, not to Folio") { await js("return document.activeElement.value") as? String == "k" }
        _ = await js("folio.ui.escape(); document.activeElement.blur()")
        browser.web.evaluateJavaScript("folio.ui.copy('van Folio')", completionHandler: nil)
        try await wait("copies") { NSPasteboard.general.string(forType: .string) == "van Folio" }
        choose("postit")
        try await wait("menu: post-it") { browser.state?.on.contains("postit") == true }
        choose("postit")

        // a file that Folio makes
        browser.web.evaluateJavaScript("folio.exportBook(folio.reader.meta)", completionHandler: nil)
        try await wait("an export is saved") {
            let made = (try? FileManager.default.contentsOfDirectory(atPath: env["SAVE_TO"]!)) ?? []
            return made.contains { (try? Data(contentsOf: URL(fileURLWithPath: env["SAVE_TO"]! + "/" + $0)))?.starts(with: Data("%PDF".utf8)) == true }
        }

        choose("shelf")
        try await wait("menu: back to the shelf") { browser.state?.mode != "reading" }
        try await Task.sleep(for: .seconds(1))
        let had = await js("return folio.metas.length") as? Int ?? 0
        app.application(NSApp, open: Array(files.dropFirst()))
        try await wait("two books from Finder at once", 120) { (await js("return folio.importing ? 0 : folio.metas.length") as? Int ?? 0) >= had + 1 }
        choose("light")
        await picture("7-licht")
        choose("light")
        choose("settings")
        try await wait("menu: settings") { browser.state?.on.contains("settings") == true }
        await picture("8-instellingen")
        choose("settings")
    }

    // ------------------------------------------------------------------ and the next
    private func again() async throws {
        try await wait("Folio starts by itself, signed in from the keychain") { browser.state != nil }
        check("without a question", browser.window.attachedSheet == nil && browser.welcome.isHidden)
        check("the books are still there", (await js("return folio.metas.some((m) => /Proefboek/.test(m.title))") as? Bool) == true)
        check("and the bookmark", (await js("return folio.metas.find((m) => /Proefboek/.test(m.title)).bookmarks.length") as? Int) == 1)
        check("a copy of Folio is kept for when there is no server", await js("await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller") as? Bool == true)
        await picture("9-tweede-keer")
    }

    // ------------------------------------------------------------------ without the server
    private func alone() async throws {
        try await wait("Folio starts without its server") { browser.state != nil }
        _ = await js("folio.openBookById(folio.metas.find((m) => /Proefboek/.test(m.title)).id)")
        try await wait("and opens a book that was read before") { await settled() }
        await picture("10-zonder-server")
        if let server = Server.saved { Keychain.forget(server) }
        Server.saved = nil
    }
}

extension App {
    func name(of command: NSObject) -> String { Mirror(reflecting: command).children.first { $0.label == "name" }?.value as? String ?? "" }
}
