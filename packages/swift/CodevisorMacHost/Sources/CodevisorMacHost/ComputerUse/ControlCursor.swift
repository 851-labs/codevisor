import AppKit

func cursorIsAbove(_ window: CGWindowID, cursor: CGWindowID, frontToBack: [CGWindowID]) -> Bool {
  guard let place = frontToBack.firstIndex(of: cursor), let app = frontToBack.firstIndex(of: window) else {
    return false
  }
  return place < app
}

struct ControlCursor: Decodable {
  struct Location: Decodable {
    let x: Double
    let y: Double
  }
  struct Bounds: Decodable {
    let width: Double
    let height: Double
  }
  let session: String
  let pid: pid_t
  let window: CGWindowID
  let color: Int
  let at: Location
  let bounds: Bounds
  let clicks: Int

  private struct Bitmap {
    let code: UInt64
    let pixels: Data
  }
  private final class Frames: @unchecked Sendable {
    private let lock = NSLock()
    private var images: [String: Bitmap] = [:]
    func publish(_ next: [String: Bitmap]) { lock.withLock { images = next } }
    func lookup(_ key: String) -> Bitmap? { lock.withLock { images[key] } }
  }
  private static let frames = Frames()
  @MainActor private static var panels: [String: ComputerUseCursorPanel] = [:]
  @MainActor private static var clicks: [String: Int] = [:]

  static func sample(_ key: Data, _ out: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64) -> UInt64 {
    guard let session = String(data: key, encoding: .utf8), let frame = frames.lookup(session.lowercased()),
      let out, frame.pixels.count <= capacity
    else { return 1 }
    frame.pixels.copyBytes(to: out, count: frame.pixels.count)
    return frame.code
  }

  @MainActor private static var tracking: Task<Void, Never>?

  @MainActor private static func position(_ items: [ControlCursor]) {
    let visible =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] ?? []
    for item in items {
      guard let panel = panels[item.session.lowercased()] else { continue }
      let info = visible.first { row in
        (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value == item.window
          && (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == item.pid
      }
      guard let bounds = info?[kCGWindowBounds as String] as? [String: Any],
        let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary),
        abs(rect.width - item.bounds.width) <= 1, abs(rect.height - item.bounds.height) <= 1
      else { panel.orderOut(nil); continue }
      let tip = CGPoint(
        x: rect.minX + item.at.x * rect.width,
        y: (NSScreen.screens.first?.frame.maxY ?? 0) - rect.minY - item.at.y * rect.height)
      panel.setFrameOrigin(computerUseCursorPanelOrigin(for: tip))
      let order = visible.compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value }
      if !cursorIsAbove(item.window, cursor: CGWindowID(panel.windowNumber), frontToBack: order) {
        panel.order(.above, relativeTo: Int(item.window))
      }
    }
  }

  @MainActor static func apply(_ items: [ControlCursor]) {
    var next: [String: Bitmap] = [:]
    for item in items {
      let key = item.session.lowercased()
      let panel = panels[key] ?? makePanel()
      guard let view = panel.contentView as? ComputerUseCursorView else { continue }
      view.tint = ComputerUseCursorPalette.color(at: item.color)
      panels[key] = panel
      let code = UInt64(item.at.x * 65535) * 65536 + UInt64(item.at.y * 65535) + 2
      if let pixels = bitmap(view) { next[key] = Bitmap(code: code, pixels: pixels) }
    }
    for key in Array(panels.keys) where next[key] == nil {
      panels.removeValue(forKey: key)?.orderOut(nil)
      clicks.removeValue(forKey: key)
    }
    frames.publish(next)
    tracking?.cancel()
    tracking = nil
    guard !items.isEmpty else { return }
    position(items)
    for item in items { pulse(item) }
    tracking = Task {
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
        position(items)
      }
    }
  }

  @MainActor private static func pulse(_ item: ControlCursor) {
    let key = item.session.lowercased()
    let previous = clicks.updateValue(item.clicks, forKey: key) ?? 0
    guard item.clicks > previous, let panel = panels[key], panel.isVisible else { return }
    let pulse = CABasicAnimation(keyPath: "opacity")
    pulse.fromValue = 0.45
    pulse.toValue = 1
    pulse.duration = 0.18
    panel.contentView?.layer?.add(pulse, forKey: "computer-use-click")
  }

  @MainActor private static func makePanel() -> ComputerUseCursorPanel {
    let rect = CGRect(origin: .zero, size: ComputerUseCursorMetrics.windowSize)
    let panel = ComputerUseCursorPanel(
      contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.backgroundColor = .clear
    panel.isOpaque = false
    panel.hasShadow = false
    panel.ignoresMouseEvents = true
    panel.hidesOnDeactivate = false
    panel.level = .normal
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.animationBehavior = .none
    let view = ComputerUseCursorView(frame: rect)
    view.wantsLayer = true
    panel.contentView = view
    return panel
  }

  @MainActor private static func bitmap(_ view: ComputerUseCursorView) -> Data? {
    guard
      let ctx = CGContext(
        data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 256,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
      let bytes = ctx.data
    else { return nil }
    let tip = ComputerUseCursorMetrics.tipAnchor
    ctx.translateBy(x: 32 - tip.x, y: 32 - tip.y)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: false)
    view.draw(view.bounds)
    NSGraphicsContext.restoreGraphicsState()
    let pixels = bytes.assumingMemoryBound(to: UInt8.self)
    for i in stride(from: 0, to: 16384, by: 4) {
      let alpha = Int(pixels[i + 3])
      if alpha > 0 && alpha < 255 {
        for j in i..<(i + 3) { pixels[j] = UInt8(clamping: Int(pixels[j]) * 255 / alpha) }
      }
    }
    return Data(bytes: bytes, count: 16384)
  }
}
