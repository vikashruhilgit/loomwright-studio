// A real mouse and keyboard for the window tests on GitHub's Mac (`real-input.ts`): it posts the events macOS itself would.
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
    let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: number(1), y: number(2)), mouseButton: button)
    // Said outright: after a key pressed with command, macOS may still count command as held, and a click with it opens a tab behind.
    event?.flags = []
    send(event)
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
    // A key by its place on the keyboard: 0 is A. With "command" after it, that key is held.
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(number(1)), keyDown: down)
        event?.flags = given.last == "command" ? .maskCommand : []
        send(event)
    }
case "drag":
    mouse(.mouseMoved)
    mouse(.leftMouseDown)
    usleep(300_000)
    for part in 1...10 {
        let done = Double(part) / 10
        let at = CGPoint(x: number(1) + (number(3) - number(1)) * done, y: number(2) + (number(4) - number(2)) * done)
        send(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: at, mouseButton: .left))
    }
    usleep(300_000)
    send(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: CGPoint(x: number(3), y: number(4)), mouseButton: .left))
default:
    fail("unknown")
}
