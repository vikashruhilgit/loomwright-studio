// A real mouse and keyboard for a window test on GitHub's Mac (e2e/browser-input.spec.ts): it posts the events macOS itself would.
// Never run on a person's Mac: it moves their pointer.
import CoreGraphics
import Foundation

func fail(_ words: String) -> Never {
    FileHandle.standardError.write((words + "\n").data(using: .utf8)!)
    exit(1)
}
guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else { fail("only on GitHub's machines") }
guard CGPreflightPostEventAccess() else { fail("macOS doesn't let this program send mouse and key events") }

let given = Array(CommandLine.arguments.dropFirst())
func number(_ at: Int) -> Double {
    guard at < given.count, let value = Double(given[at]) else { fail("a number is missing") }
    return value
}
func send(_ event: CGEvent?) {
    guard let event else { fail("no event") }
    event.post(tap: .cghidEventTap)
    usleep(30_000)
}
func mouse(_ type: CGEventType, _ button: CGMouseButton = .left) {
    send(CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: number(1), y: number(2)), mouseButton: button))
}

switch given.first {
case "click":
    mouse(.mouseMoved)
    mouse(.leftMouseDown)
    mouse(.leftMouseUp)
case "right":
    mouse(.mouseMoved)
    mouse(.rightMouseDown, .right)
    mouse(.rightMouseUp, .right)
case "wheel":
    mouse(.mouseMoved)
    for _ in 0..<5 { send(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -100, wheel2: 0, wheel3: 0)) }
case "key":
    // A key by its place on the keyboard: 0 is A.
    let code = CGKeyCode(number(1))
    send(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
    send(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false))
default:
    fail("unknown")
}
