import AppKit

/// The app speaks Dutch on a Mac that is set to Dutch, and English otherwise.
let inDutch = (Locale.preferredLanguages.first ?? "").hasPrefix("nl")
func T(_ english: String, _ dutch: String) -> String { inDutch ? dutch : english }

/// Folio's own picture, from the app itself: the system's icon service can keep an app waiting.
@MainActor let appIcon = Bundle.main.url(forResource: "Folio", withExtension: "icns").flatMap { NSImage(contentsOf: $0) } ?? NSImage()
