import Foundation

/// The app speaks Dutch on a Mac that is set to Dutch, and English otherwise.
let inDutch = (Locale.preferredLanguages.first ?? "").hasPrefix("nl")
func T(_ english: String, _ dutch: String) -> String { inDutch ? dutch : english }
