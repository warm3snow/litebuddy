import Foundation
import ApplicationServices
import CoreGraphics

func writeJSON(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
       let text = String(data: data, encoding: .utf8) {
        print(text)
        fflush(stdout)
    }
}

func numberOrNil(_ v: Any?) -> Double? {
    if let n = v as? NSNumber { return n.doubleValue }
    if let d = v as? Double { return d }
    if let i = v as? Int { return Double(i) }
    return nil
}

func fail(_ id: Int, _ message: String) -> [String: Any] {
    return ["id": id, "ok": false, "error": message]
}

func handle(id: Int, method: String, params: [String: Any]) -> [String: Any] {
    switch method {
    case "ping":
        return ["id": id, "ok": true, "result": ["pong": true]]

    case "check":
        return ["id": id, "ok": true, "result": ["accessibility": AXIsProcessTrusted(), "screenRecording": screenRecordingAllowed()]]

    case "listWindows":
        return ["id": id, "ok": true, "result": listWindows()]

    case "openApp":
        guard let name = params["name"] as? String, !name.isEmpty else { return fail(id, "name required") }
        return openApp(name: name) ? ["id": id, "ok": true, "result": ["opened": name]] : fail(id, "Unable to open app: \(name)")

    case "focusWindow":
        let ok = focusWindow(app: params["app"] as? String, title: params["title"] as? String)
        return ok ? ["id": id, "ok": true, "result": ["focused": true]] : fail(id, "Unable to focus window")

    case "uiTree":
        let tree = uiTree(
            app: params["app"] as? String,
            maxDepth: params["maxDepth"] as? Int ?? 8,
            maxNodes: params["maxNodes"] as? Int ?? 200
        )
        return ["id": id, "ok": true, "result": tree]

    case "click":
        let right = (params["button"] as? String) == "right"
        let count = params["count"] as? Int ?? 1
        if let eid = params["elementId"] as? String, !eid.isEmpty {
            guard let pt = elementCenter(id: eid) else { return fail(id, "Element \(eid) not found; fetch the UI tree again") }
            click(x: pt.x, y: pt.y, right: right, count: count)
            return ["id": id, "ok": true, "result": ["x": pt.x, "y": pt.y]]
        }
        guard let x = numberOrNil(params["x"]), let y = numberOrNil(params["y"]) else { return fail(id, "x/y or elementId is required") }
        click(x: x, y: y, right: right, count: count)
        return ["id": id, "ok": true, "result": ["x": x, "y": y]]

    case "type":
        let text = params["text"] as? String ?? ""
        typeText(text)
        return ["id": id, "ok": true, "result": ["typed": text.count]]

    case "key":
        let combo = params["combo"] as? String ?? ""
        if let err = pressCombo(combo) { return fail(id, err) }
        return ["id": id, "ok": true, "result": ["combo": combo]]

    case "scroll":
        let dx = numberOrNil(params["dx"]) ?? 0
        let dy = numberOrNil(params["dy"]) ?? 0
        if let x = numberOrNil(params["x"]), let y = numberOrNil(params["y"]) {
            CGWarpMouseCursorPosition(CGPoint(x: x, y: y))
            usleep(20_000)
        }
        scroll(dx: dx, dy: dy)
        return ["id": id, "ok": true, "result": ["dx": dx, "dy": dy]]

    case "drag":
        guard let fx = numberOrNil(params["fromX"]), let fy = numberOrNil(params["fromY"]),
              let tx = numberOrNil(params["toX"]), let ty = numberOrNil(params["toY"]) else {
            return fail(id, "fromX/fromY/toX/toY are required")
        }
        drag(fromX: fx, fromY: fy, toX: tx, toY: ty, durationMs: params["durationMs"] as? Int ?? 300)
        return ["id": id, "ok": true, "result": ["ok": true]]

    case "screenshot":
        var windowId: Int? = params["windowId"] as? Int
        if windowId == nil, let w = params["window"] as? String, !w.isEmpty {
            windowId = findWindowId(query: w)
        }
        var region: [Double]? = nil
        if let arr = params["region"] as? [Any], arr.count == 4 {
            let nums = arr.compactMap { numberOrNil($0) }
            if nums.count == 4 { region = nums }
        }
        if let shot = takeScreenshot(windowId: windowId, region: region) {
            return ["id": id, "ok": true, "result": shot]
        }
        return fail(id, "Screenshot failed (missing Screen Recording permission or window not found)")

    default:
        return fail(id, "unknown method: \(method)")
    }
}

if CommandLine.arguments.contains("--check") {
    writeJSON(["accessibility": AXIsProcessTrusted(), "screenRecording": screenRecordingAllowed()])
    exit(0)
}

while let line = readLine() {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
          let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        writeJSON(fail(0, "invalid json"))
        continue
    }
    let id = dict["id"] as? Int ?? 0
    let method = dict["method"] as? String ?? ""
    let params = dict["params"] as? [String: Any] ?? [:]
    writeJSON(handle(id: id, method: method, params: params))
}
