import AppKit

/// What stands in the window while there is no Folio in it: where is yours, or why can't it be reached.
@MainActor
final class Welcome: NSView, NSTextFieldDelegate {
    var onGo: ((Server) -> Void)?
    var onBack: (() -> Void)?

    private let title = NSTextField(labelWithString: "")
    private let text = NSTextField(wrappingLabelWithString: "")
    private let wrong = NSTextField(wrappingLabelWithString: " ")
    let address = NSTextField(string: "")
    private lazy var go = NSButton(title: "", target: self, action: #selector(submit))
    private lazy var back = NSButton(title: T("Cancel", "Annuleer"), target: self, action: #selector(goBack))

    init() {
        super.init(frame: .zero)
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.setAccessibilityElement(false)
        title.font = .systemFont(ofSize: 22, weight: .semibold)
        text.textColor = .secondaryLabelColor
        wrong.textColor = .systemRed
        for label in [title, text, wrong] { label.alignment = .center }
        address.placeholderString = "folio.example.com"
        address.contentType = .URL
        address.controlSize = .large
        address.font = .systemFont(ofSize: 15)
        address.setAccessibilityLabel(T("Address of your Folio", "Adres van je Folio"))
        address.delegate = self
        go.keyEquivalent = "\r"
        go.controlSize = .large
        back.keyEquivalent = "\u{1b}"
        back.controlSize = .large
        let buttons = NSStackView(views: [back, go])
        let all = NSStackView(views: [icon, title, text, address, wrong, buttons])
        all.orientation = .vertical
        all.spacing = 14
        all.translatesAutoresizingMaskIntoConstraints = false
        addSubview(all)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 112), icon.heightAnchor.constraint(equalToConstant: 112),
            address.widthAnchor.constraint(equalToConstant: 340), text.widthAnchor.constraint(equalToConstant: 380), wrong.widthAnchor.constraint(equalToConstant: 380),
            all.centerXAnchor.constraint(equalTo: centerXAnchor), all.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    /// `trouble`: why the server at this address can't be used. `canGoBack`: Folio is still open behind this.
    func show(_ server: Server?, trouble: String? = nil, canGoBack: Bool = false) {
        title.stringValue = trouble == nil ? T("Where is your Folio?", "Waar staat je Folio?") : T("Folio can’t be reached", "Folio is niet bereikbaar")
        text.stringValue = trouble ?? T("The address you open it with in your browser.", "Het adres waarmee je hem in je browser opent.")
        go.title = trouble == nil ? T("Open", "Open") : T("Try Again", "Probeer opnieuw")
        address.stringValue = server?.url.absoluteString ?? ""
        wrong.stringValue = " "
        back.isHidden = !canGoBack
    }

    func controlTextDidChange(_ note: Notification) { wrong.stringValue = " " }

    @objc func submit() {
        guard let server = Server(typed: address.stringValue) else {
            wrong.stringValue = T("Type an address that begins with https://", "Typ een adres dat met https:// begint")
            return
        }
        onGo?(server)
    }

    @objc private func goBack() { onBack?() }
}
