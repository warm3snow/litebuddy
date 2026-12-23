import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

func listWindows() -> [[String: Any]] {
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let raw = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return [] }
    let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    var out: [[String: Any]] = []
    for w in raw {
        guard let pid = w[kCGWindowOwnerPID as String] as? pid_t,
              let app = w[kCGWindowOwnerName as String] as? String,
              let layer = w[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
        let title = w[kCGWindowName as String] as? String ?? ""
        let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
        let x = (b["X"] as? NSNumber)?.doubleValue ?? 0
        let y = (b["Y"] as? NSNumber)?.doubleValue ?? 0
        let width = (b["Width"] as? NSNumber)?.doubleValue ?? 0
        let height = (b["Height"] as? NSNumber)?.doubleValue ?? 0
        let wid = (w[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0
        if width <= 1 || height <= 1 { continue }
        out.append([
            "app": app,
            "pid": Int(pid),
            "title": title,
            "windowId": wid,
            "bounds": ["x": x, "y": y, "width": width, "height": height],
            "focused": pid == frontPid,
        ])
    }
    return out
}

func findWindowId(query: String) -> Int? {
    let q = query.lowercased()
    for w in listWindows() {
        let app = (w["app"] as? String ?? "").lowercased()
        let title = (w["title"] as? String ?? "").lowercased()
        if app.contains(q) || title.contains(q) {
            return w["windowId"] as? Int
        }
    }
    return nil
}

func findRunningApp(name: String) -> NSRunningApplication? {
    let q = name.lowercased()
    for app in NSWorkspace.shared.runningApplications {
        let ln = (app.localizedName ?? "").lowercased()
        let bid = (app.bundleIdentifier ?? "").lowercased()
        if ln == q || bid == q || (!q.isEmpty && (ln.contains(q) || bid.contains(q))) {
            return app
        }
    }
    return nil
}

func openApp(name: String) -> Bool {
    if let running = findRunningApp(name: name) {
        if running.activate(options: [.activateAllWindows]) { return true }
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    p.arguments = ["-a", name]
    do {
        try p.run()
        p.waitUntilExit()
        if p.terminationStatus == 0 {
            usleep(350_000)
            return true
        }
    } catch {
        return false
    }
    return false
}

func focusWindow(app: String?, title: String?) -> Bool {
    guard let target = app.flatMap({ findRunningApp(name: $0) }) ?? NSWorkspace.shared.frontmostApplication else { return false }
    _ = target.activate(options: [.activateAllWindows])
    usleep(120_000)
    if let title = title, !title.isEmpty {
        let root = AXUIElementCreateApplication(target.processIdentifier)
        var value: CFTypeRef?
        if AXUIElementCopyAttributeValue(root, kAXWindowsAttribute as CFString, &value) == .success,
           let windows = value as? [AXUIElement] {
            let q = title.lowercased()
            for win in windows {
                var t: CFTypeRef?
                AXUIElementCopyAttributeValue(win, kAXTitleAttribute as CFString, &t)
                if let ws = t as? String, ws.lowercased().contains(q) {
                    AXUIElementPerformAction(win, kAXRaiseAction as CFString)
                    AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
                    break
                }
            }
        }
    }
    return true
}

// MARK: - Accessibility tree

private var axCache: [String: AXUIElement] = [:]

private func axValue(_ el: AXUIElement, _ attr: String) -> Any? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &value)
    if err != .success { return nil }
    return value
}

private func axString(_ el: AXUIElement, _ attr: String) -> String {
    guard let v = axValue(el, attr) else { return "" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
}

private func axBounds(_ el: AXUIElement) -> [String: Double] {
    var pos = CGPoint.zero
    var size = CGSize.zero
    if let v = axValue(el, kAXPositionAttribute as String), CFGetTypeID(v as CFTypeRef) == AXValueGetTypeID() {
        AXValueGetValue(v as! AXValue, .cgPoint, &pos)
    }
    if let v = axValue(el, kAXSizeAttribute as String), CFGetTypeID(v as CFTypeRef) == AXValueGetTypeID() {
        AXValueGetValue(v as! AXValue, .cgSize, &size)
    }
    return ["x": Double(pos.x), "y": Double(pos.y), "width": Double(size.width), "height": Double(size.height)]
}

private func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    if AXUIElementCopyActionNames(el, &names) == .success, let arr = names as? [String] { return arr }
    return []
}

func uiTree(app: String?, maxDepth: Int, maxNodes: Int) -> [String: Any] {
    guard let pid = app.flatMap({ findRunningApp(name: $0)?.processIdentifier }) ?? NSWorkspace.shared.frontmostApplication?.processIdentifier else {
        return ["app": "", "nodes": [], "error": "Target app not found"]
    }
    let appName = NSRunningApplication(processIdentifier: pid)?.localizedName ?? app ?? ""
    axCache.removeAll()
    var nodes: [[String: Any]] = []
    var counter = 0
    let root = AXUIElementCreateApplication(pid)

    func walk(_ el: AXUIElement, depth: Int) {
        if counter >= maxNodes { return }
        let id = "e\(counter)"
        counter += 1
        axCache[id] = el
        let role = axString(el, kAXRoleAttribute as String)
        let title = axString(el, kAXTitleAttribute as String)
        let value = axString(el, kAXValueAttribute as String)
        let desc = axString(el, kAXDescriptionAttribute as String)
        var node: [String: Any] = [
            "id": id,
            "role": role,
            "title": title,
            "value": value.count > 120 ? String(value.prefix(120)) : value,
            "description": desc,
            "bounds": axBounds(el),
            "actions": axActions(el),
            "depth": depth,
        ]
        node["enabled"] = (axValue(el, kAXEnabledAttribute as String) as? Bool) ?? true
        nodes.append(node)
        if depth >= maxDepth { return }
        if let children = axValue(el, kAXChildrenAttribute as String) as? [AXUIElement] {
            for child in children {
                if counter >= maxNodes { break }
                walk(child, depth: depth + 1)
            }
        }
    }

    walk(root, depth: 0)
    return ["app": appName, "pid": Int(pid), "nodes": nodes]
}

func elementCenter(id: String) -> CGPoint? {
    guard let el = axCache[id] else { return nil }
    let b = axBounds(el)
    let w = b["width"] ?? 0
    let h = b["height"] ?? 0
    if w <= 0 || h <= 0 { return nil }
    return CGPoint(x: (b["x"] ?? 0) + w / 2, y: (b["y"] ?? 0) + h / 2)
}
