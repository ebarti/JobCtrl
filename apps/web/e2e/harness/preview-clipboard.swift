// Interactive macOS qualification. Select the synthetic document in Preview,
// copy it, then perform a plain-text paste into an independent AppKit text view.
import AppKit
import ApplicationServices

struct Failure: LocalizedError {
    var errorDescription: String? { message }
    let message: String
    init(_ message: String) { self.message = message }
}

func waitUntil(_ operation: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(8)
    while !operation() {
        if Date() >= deadline { return false }
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    return true
}

func attribute(_ element: AXUIElement, _ key: CFString) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key, &value) == .success else { return nil }
    return value
}

func shortcut(_ key: CGKeyCode, to pid: pid_t) {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down)
        event?.flags = .maskCommand
        event?.postToPid(pid)
    }
}

func copyInPreview(_ url: URL) throws -> String {
    guard AXIsProcessTrusted() else { throw Failure("Accessibility access is required for the Preview UI test.") }
    NSApplication.shared.setActivationPolicy(.prohibited)
    let workspace = NSWorkspace.shared
    let previousApp = workspace.frontmostApplication
    guard previousApp?.bundleIdentifier != "com.apple.loginwindow", CGDisplayIsActive(CGMainDisplayID()) != 0 else {
        throw Failure("Unlock the Mac and activate its display to run the native Preview clipboard journey.")
    }
    let existing = Set(NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Preview").map(\.processIdentifier))
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.createsNewApplicationInstance = true
    configuration.addsToRecentItems = false
    configuration.arguments = ["-ApplePersistenceIgnoreState", "YES", "-NSQuitAlwaysKeepsWindows", "NO"]
    guard let previewURL = workspace.urlForApplication(withBundleIdentifier: "com.apple.Preview") else {
        throw Failure("macOS Preview is unavailable.")
    }
    var opened: NSRunningApplication?
    var openError: Error?
    workspace.open([url], withApplicationAt: previewURL, configuration: configuration) { app, error in
        opened = app
        openError = error
    }
    guard waitUntil({ opened != nil || openError != nil }), let app = opened else {
        throw openError ?? Failure("Preview did not open the synthetic PDF.")
    }
    guard !existing.contains(app.processIdentifier) else { throw Failure("Preview reused an existing instance.") }
    defer {
        app.terminate()
        previousApp?.activate(options: [])
    }
    app.activate(options: [])
    let application = AXUIElementCreateApplication(app.processIdentifier)
    func ownsFrontDocument() -> Bool {
        guard app.isActive else { return false }
        if let window = attribute(application, kAXFocusedWindowAttribute as CFString),
           CFGetTypeID(window) == AXUIElementGetTypeID(),
           let document = attribute(window as! AXUIElement, kAXDocumentAttribute as CFString) as? String,
           let actual = URL(string: document) {
            return actual.resolvingSymlinksInPath().path == url.resolvingSymlinksInPath().path
        }
        // Preview can expose the document title before it publishes its AX document URL.
        // Each test uses a fresh process and UUID filename.
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.contains { window in
            guard window[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier,
                  let title = window[kCGWindowName as String] as? String else { return false }
            return [url.lastPathComponent, url.deletingPathExtension().lastPathComponent].contains(title)
        }
    }
    guard waitUntil(ownsFrontDocument) else { throw Failure("The synthetic PDF did not gain focus in Preview.") }
    let board = NSPasteboard.general
    let originalChange = board.changeCount
    let savedItems = try (board.pasteboardItems ?? []).map { item -> NSPasteboardItem in
        let copy = NSPasteboardItem()
        for type in item.types {
            guard let data = item.data(forType: type), copy.setData(data, forType: type) else {
                throw Failure("Unable to preserve the clipboard before running the Preview UI test.")
            }
        }
        return copy
    }
    guard board.changeCount == originalChange, ownsFrontDocument() else {
        throw Failure("Clipboard or front document changed before copying.")
    }
    shortcut(0, to: app.processIdentifier) // Command-A selects the text across lines
    RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    guard ownsFrontDocument() else { throw Failure("Preview lost focus before Copy.") }
    shortcut(8, to: app.processIdentifier) // Command-C
    guard waitUntil({ board.changeCount != originalChange }) else { throw Failure("Copy in Preview produced no clipboard change.") }
    let copiedChange = board.changeCount
    defer {
        if board.changeCount == copiedChange {
            board.clearContents()
            if !savedItems.isEmpty { board.writeObjects(savedItems) }
        }
    }
    let destination = NSTextView(frame: .zero)
    destination.pasteAsPlainText(nil)
    guard !destination.string.isEmpty else { throw Failure("The native text view received no text from Preview.") }
    return destination.string
}

do {
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    print(try copyInPreview(url))
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
