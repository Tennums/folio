import AppKit

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = App()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    #if SELFTEST
    let test = SelfTest(delegate)
    test.start()
    #endif
    withExtendedLifetime(delegate) { app.run() }
}
