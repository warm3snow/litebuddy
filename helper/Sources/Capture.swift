import Foundation
import CoreGraphics
import ImageIO

func screenRecordingAllowed() -> Bool {
    if #available(macOS 10.15, *) {
        return CGPreflightScreenCaptureAccess()
    }
    return true
}

func takeScreenshot(windowId: Int?, region: [Double]?) -> [String: Any]? {
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let dir = "\(home)/.litebuddy/tmp"
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    let ts = Int(Date().timeIntervalSince1970 * 1000)
    let path = "\(dir)/shot-\(ts).png"

    var args = ["-x"]
    if let wid = windowId, wid > 0 {
        args += ["-l", String(wid)]
    }
    if let r = region, r.count == 4 {
        args += ["-R", "\(Int(r[0])),\(Int(r[1])),\(Int(r[2])),\(Int(r[3]))"]
    }
    args.append(path)

    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    p.arguments = args
    do {
        try p.run()
        p.waitUntilExit()
    } catch {
        return nil
    }
    if p.terminationStatus != 0 || !FileManager.default.fileExists(atPath: path) {
        return nil
    }

    var width = 0
    var height = 0
    if let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
       let img = CGImageSourceCreateImageAtIndex(src, 0, nil) {
        width = img.width
        height = img.height
    }
    return ["path": path, "width": width, "height": height]
}
