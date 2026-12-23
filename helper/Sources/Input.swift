import Foundation
import ApplicationServices
import CoreGraphics

private func postMouse(_ type: CGEventType, _ point: CGPoint, button: CGMouseButton, clickState: Int64 = 1) {
    guard let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { return }
    e.setIntegerValueField(.mouseEventClickState, value: clickState)
    e.post(tap: .cghidEventTap)
}

func click(x: Double, y: Double, right: Bool = false, count: Int = 1) {
    let p = CGPoint(x: x, y: y)
    CGWarpMouseCursorPosition(p)
    usleep(30_000)
    let down: CGEventType = right ? .rightMouseDown : .leftMouseDown
    let up: CGEventType = right ? .rightMouseUp : .leftMouseUp
    let button: CGMouseButton = right ? .right : .left
    let n = max(1, count)
    for i in 1...n {
        postMouse(down, p, button: button, clickState: Int64(i))
        usleep(20_000)
        postMouse(up, p, button: button, clickState: Int64(i))
        usleep(40_000)
    }
}

private func postKey(_ keyCode: CGKeyCode, flags: CGEventFlags, down: Bool) {
    guard let e = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: down) else { return }
    e.flags = flags
    e.post(tap: .cghidEventTap)
}

private func typeChar(_ s: String) {
    let utf16 = Array(s.utf16)
    if utf16.isEmpty { return }
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
        utf16.withUnsafeBufferPointer { buf in
            down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress!)
        }
        down.post(tap: .cghidEventTap)
    }
    usleep(6_000)
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
        utf16.withUnsafeBufferPointer { buf in
            up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress!)
        }
        up.post(tap: .cghidEventTap)
    }
}

func typeText(_ text: String) {
    for ch in text {
        if ch == "\n" {
            postKey(36, flags: [], down: true)
            postKey(36, flags: [], down: false)
        } else if ch == "\t" {
            postKey(48, flags: [], down: true)
            postKey(48, flags: [], down: false)
        } else {
            typeChar(String(ch))
        }
        usleep(8_000)
    }
}

private let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
    "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
    "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36,
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
    "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
    "escape": 53, "esc": 53,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
    "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "home": 115, "pageup": 116, "end": 119, "pagedown": 121,
    "left": 123, "right": 124, "down": 125, "up": 126,
]

func pressCombo(_ combo: String) -> String? {
    let parts = combo.lowercased().split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    if parts.isEmpty { return "combo is empty" }
    var flags: CGEventFlags = []
    var key: String? = nil
    for part in parts {
        switch part {
        case "cmd", "command", "meta": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option", "opt": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        case "fn": flags.insert(.maskSecondaryFn)
        default: key = part
        }
    }
    guard let keyName = key, let code = keyCodes[keyName] else { return "Unknown key: \(combo)" }
    postKey(code, flags: flags, down: true)
    usleep(25_000)
    postKey(code, flags: flags, down: false)
    return nil
}

func scroll(dx: Double, dy: Double) {
    guard let e = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(dy), wheel2: Int32(dx), wheel3: 0) else { return }
    e.post(tap: .cghidEventTap)
}

func drag(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Int) {
    let from = CGPoint(x: fromX, y: fromY)
    let to = CGPoint(x: toX, y: toY)
    CGWarpMouseCursorPosition(from)
    usleep(30_000)
    postMouse(.leftMouseDown, from, button: .left)
    let steps = max(8, min(60, durationMs / 12))
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
        postMouse(.leftMouseDragged, p, button: .left)
        usleep(useconds_t(max(1, durationMs * 1000 / steps)))
    }
    postMouse(.leftMouseUp, to, button: .left)
}
