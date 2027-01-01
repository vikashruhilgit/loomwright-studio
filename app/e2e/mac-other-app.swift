// Another app beside Studio, for the test of the window above other apps (`floating.spec.ts`), on GitHub's Mac only: a window with
// a text field that has the keyboard. It says on its output, one line of JSON each time, what is in the field and what it has.
// A line on its input is what it does: "front", "full", "window", "seen <pid>", the windows of that process on the screen now, or
// "fonts <file>", which adds a font to the Mac until the next login, as installing one does.
import AppKit
import CoreText

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else { exit(1) }

final class Other: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 560), styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    let field = NSTextField(frame: NSRect(x: 20, y: 500, width: 300, height: 24))

    func tell(_ more: [String: Any] = [:]) {
        // From the upper left, as the mouse counts.
        let on = window.convertToScreen(field.convert(field.bounds, to: nil))
        let now: [String: Any] = ["at": [on.midX, NSScreen.screens[0].frame.height - on.midY], "text": field.stringValue, "active": NSApp.isActive, "key": window.isKeyWindow, "full": window.styleMask.contains(.fullScreen)]
        let data = try! JSONSerialization.data(withJSONObject: now.merging(more) { $1 })
        FileHandle.standardOutput.write(data + "\n".data(using: .utf8)!)
    }
    func applicationDidFinishLaunching(_ note: Notification) {
        field.delegate = self
        window.contentView!.addSubview(field)
        window.collectionBehavior = [.fullScreenPrimary]
        window.setFrameOrigin(NSPoint(x: 40, y: 80))
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification, NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification, NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in self.tell() }
        }
        front()
        Thread.detachNewThread {
            while let line = readLine() { DispatchQueue.main.async { self.obey(line) } }
            exit(0)
        }
    }
    func front() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window.makeFirstResponder(field)
        field.currentEditor()?.selectedRange = NSRange(location: field.stringValue.count, length: 0)
        tell()
    }
    func obey(_ line: String) {
        let words = line.split(separator: " ")
        switch words.first {
        case "front": front()
        case "full": if !window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
        case "window": if window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
        case "seen":
            let all = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
            let own = all.filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(words[1]) }
            tell(["seen": own.map { ($0[kCGWindowBounds as String] as? [String: Any])?["Width"] as? Double ?? 0 }])
        case "fonts": tell(["fonts": CTFontManagerRegisterFontsForURL(URL(fileURLWithPath: String(line.dropFirst(6))) as CFURL, .session, nil)])
        default: tell()
        }
    }
    func controlTextDidChange(_ note: Notification) { tell() }
}

let app = NSApplication.shared
let other = Other()
app.setActivationPolicy(.regular)
app.delegate = other
app.run()
