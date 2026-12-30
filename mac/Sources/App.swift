import AppKit

@MainActor
final class App: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private(set) lazy var browser = Browser()

    func applicationWillFinishLaunching(_ note: Notification) { NSApp.mainMenu = menus() }

    func applicationDidFinishLaunching(_ note: Notification) {
        browser.start()
        NSApp.activate()
    }

    func application(_ app: NSApplication, open urls: [URL]) { browser.open(urls.filter(\.isFileURL)) }

    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        browser.rest { app.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows { browser.window.makeKeyAndOrderFront(nil) }
        return true
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    // ------------------------------------------------------------------ the menus
    /// What a menu item asks of the page (bridge.js), and in which rooms it can: on the shelf, in the hall, reading.
    private final class Command: NSObject {
        let name: String
        let modes: Set<String>
        init(_ name: String, _ modes: Set<String>) { self.name = name; self.modes = modes }
    }

    private nonisolated static let anywhere: Set<String> = ["shelf", "hall", "reading"]
    private nonisolated static let books: Set<String> = ["shelf", "hall"]
    private nonisolated static let reading: Set<String> = ["reading"]

    private func item(_ title: String, _ name: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, in modes: Set<String> = App.anywhere) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(command(_:)), keyEquivalent: key)
        item.keyEquivalentModifierMask = mods
        item.target = self
        item.representedObject = Command(name, modes)
        return item
    }

    private func plain(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, _ target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = mods
        item.target = target
        return item
    }

    private func menus() -> NSMenu {
        let bar = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let menu = NSMenu(title: title)
            menu.items = items
            let top = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            top.submenu = menu
            bar.addItem(top)
            return menu
        }
        func line() -> NSMenuItem { .separator() }
        func arrow(_ code: Int) -> String { String(UnicodeScalar(code)!) }
        let reading = App.reading, books = App.books

        let services = NSMenuItem(title: T("Services", "Voorzieningen"), action: nil, keyEquivalent: "")
        services.submenu = NSMenu()
        NSApp.servicesMenu = services.submenu
        _ = add("Folio", [
            plain(T("About Folio", "Over Folio"), #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            line(),
            item(T("Settings…", "Instellingen…"), "settings", ","),
            plain(T("Address of Your Folio…", "Adres van je Folio…"), #selector(changeServer), "", [], self),
            line(), services, line(),
            plain(T("Hide Folio", "Verberg Folio"), #selector(NSApplication.hide(_:)), "h"),
            plain(T("Hide Others", "Verberg andere"), #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            plain(T("Show All", "Toon alles"), #selector(NSApplication.unhideAllApplications(_:))),
            line(),
            plain(T("Quit Folio", "Stop Folio"), #selector(NSApplication.terminate(_:)), "q"),
        ])
        _ = add(T("File", "Archief"), [
            item(T("Add Books…", "Voeg boeken toe…"), "addFiles", "o"),
            item(T("Add a Folder as a Shelf…", "Voeg een map toe als plank…"), "addFolder", "o", [.command, .shift]),
            line(),
            item(T("From Zotero…", "Uit Zotero…"), "zotero", in: books),
            item(T("Refresh the NAS", "Vernieuw de NAS"), "nas", in: books),
            line(),
            plain(T("Close Window", "Sluit venster"), #selector(NSWindow.performClose(_:)), "w"),
        ])
        _ = add(T("Edit", "Wijzig"), [
            plain(T("Undo", "Herstel"), #selector(undoOne), "z", .command, self),
            plain(T("Redo", "Opnieuw"), #selector(redoOne), "z", [.command, .shift], self),
            line(),
            plain(T("Cut", "Knip"), #selector(NSText.cut(_:)), "x"),
            plain(T("Copy", "Kopieer"), #selector(copyOne), "c", .command, self),
            item(T("Copy with Its Source", "Kopieer met bron"), "cite", "c", [.command, .shift], in: reading),
            plain(T("Paste", "Plak"), #selector(NSText.paste(_:)), "v"),
            plain(T("Select All", "Selecteer alles"), #selector(NSText.selectAll(_:)), "a"),
            line(),
            item(T("Find…", "Zoek…"), "find", "f"),
            item(T("Find Next", "Zoek volgende"), "findNext", "g", in: reading),
            item(T("Find Previous", "Zoek vorige"), "findPrev", "g", [.command, .shift], in: reading),
        ])
        // (⌘= is ⌘+ without shift; the menu shows one of them)
        let equals = item(T("Zoom In", "Zoom in"), "bigger", "=")
        equals.isHidden = true
        equals.allowsKeyEquivalentWhenHidden = true
        _ = add(T("View", "Weergave"), [
            item(T("The Whole Library", "De hele bibliotheek"), "hall", "1", in: ["shelf"]),
            item(T("All Books", "Alle boeken"), "index", "2", in: books),
            item(T("Arrange the Shelf", "Schik de plank"), "arrange", "3", in: books),
            item(T("Light and Room", "Licht en kamer"), "light", "l"),
            line(),
            item(T("Zoom In", "Zoom in"), "bigger", "+"), equals,
            item(T("Zoom Out", "Zoom uit"), "smaller", "-"),
            item(T("Fit", "Passend"), "fit", "0", in: ["hall", "reading"]),
            line(),
            plain(T("Reload", "Laad opnieuw"), #selector(reload), "r", .command, self),
            plain(T("Enter Full Screen", "Schakel schermvullende weergave in"), #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        _ = add(T("Book", "Boek"), [
            item(T("Open", "Open"), "open", arrow(NSDownArrowFunctionKey), in: ["shelf"]),
            item(T("Back to the Shelf", "Terug naar de plank"), "shelf", arrow(NSUpArrowFunctionKey), in: reading),
            item(T("About This Book", "Over dit boek"), "details", "i"),
            line(),
            item(T("Next Page", "Volgende bladzijde"), "next", arrow(NSRightArrowFunctionKey), in: reading),
            item(T("Previous Page", "Vorige bladzijde"), "prev", arrow(NSLeftArrowFunctionKey), in: reading),
            item(T("Go to Page…", "Ga naar bladzijde…"), "goto", "g", [.command, .option], in: reading),
            item(T("Contents and Notes", "Inhoud en notities"), "index", "t", in: reading),
            line(),
            item(T("Bookmark", "Bladwijzer"), "bookmark", "d", in: reading),
            item(T("Post-it", "Post-it"), "postit", "n", [.command, .shift], in: reading),
            item(T("Reading Glass", "Leesloep"), "glass", "m", [.command, .shift], in: reading),
            line(),
            item(T("Pen", "Pen"), "pen", "1", [.command, .option], in: reading),
            item(T("Pencil", "Potlood"), "pencil", "2", [.command, .option], in: reading),
            item(T("Highlighter", "Markeerstift"), "marker", "3", [.command, .option], in: reading),
            item(T("Eraser", "Gom"), "eraser", "4", [.command, .option], in: reading),
        ])
        NSApp.windowsMenu = add(T("Window", "Venster"), [
            plain(T("Minimize", "Minimaliseer"), #selector(NSWindow.performMiniaturize(_:)), "m"),
            plain(T("Zoom", "Vergroot/verklein"), #selector(NSWindow.performZoom(_:))),
        ])
        return bar
    }

    @objc func command(_ sender: NSMenuItem) {
        if let command = sender.representedObject as? Command { browser.run(command.name) }
    }

    @objc private func changeServer() { browser.askForServer() }
    @objc private func reload() { browser.load() }

    // these are about the page, or about the text in a field
    @objc private func undoOne() { browser.run("undo") { NSApp.sendAction(Selector(("undo:")), to: nil, from: nil) } }
    @objc private func redoOne() { browser.run("redo") { NSApp.sendAction(Selector(("redo:")), to: nil, from: nil) } }
    @objc private func copyOne() { browser.run("copy") { NSApp.sendAction(#selector(NSText.copy(_:)), to: nil, from: nil) } }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        guard let command = item.representedObject as? Command else { return true }
        guard let state = browser.state, browser.welcome.isHidden else {
            item.state = .off
            return false
        }
        item.state = state.on.contains(command.name) ? .on : .off
        if command.name == "cite" { return state.on.contains("picked") }
        return command.modes.contains(state.mode) && !state.off.contains(command.name)
    }
}
