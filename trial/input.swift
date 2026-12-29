// A real mouse and keyboard for the trial on GitHub's Mac. Never run on a person's Mac.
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
    usleep(20_000)
}
func mouse(_ type: CGEventType, _ x: Double, _ y: Double, _ button: CGMouseButton = .left) {
    send(CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: button))
}
switch given.first {
case "move":
    mouse(.mouseMoved, number(1), number(2))
case "click":
    mouse(.mouseMoved, number(1), number(2))
    mouse(.leftMouseDown, number(1), number(2))
    mouse(.leftMouseUp, number(1), number(2))
case "right":
    mouse(.mouseMoved, number(1), number(2))
    mouse(.rightMouseDown, number(1), number(2), .right)
    mouse(.rightMouseUp, number(1), number(2), .right)
case "wheel":
    mouse(.mouseMoved, number(1), number(2))
    for _ in 0..<5 { send(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -100, wheel2: 0, wheel3: 0)) }
case "drag":
    mouse(.mouseMoved, number(1), number(2))
    mouse(.leftMouseDown, number(1), number(2))
    usleep(300_000)
    for part in 1...10 {
        usleep(30_000)
        let done = Double(part) / 10
        mouse(.leftMouseDragged, number(1) + (number(3) - number(1)) * done, number(2) + (number(4) - number(2)) * done)
    }
    usleep(300_000)
    mouse(.leftMouseUp, number(3), number(4))
case "key":
    let code = CGKeyCode(number(1))
    send(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
    send(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false))
default:
    fail("unknown")
}
