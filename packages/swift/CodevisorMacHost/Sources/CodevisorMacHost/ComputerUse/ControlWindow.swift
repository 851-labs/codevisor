import AppKit
import ApplicationServices
import ScreenCaptureKit

@_silgen_name("_AXUIElementGetWindow")
private func windowNumber(_ element: AXUIElement, _ id: UnsafeMutablePointer<CGWindowID>) -> AXError

struct ControlWindow {
  struct Query: Decodable, Sendable {
    let pid: pid_t
    let path: String
    let window: CGWindowID?
    let screenshot: Bool
  }

  let pid: pid_t
  let id: CGWindowID
  let element: AXUIElement
  let title: String

  static func read(_ ticket: UInt64, _ data: Data) {
    Task.detached {
      do {
        let query = try JSONDecoder().decode(Query.self, from: data)
        let window = try resolve(query)
        let observed = window.frame()
        let search = try JSONDecoder().decode(SearchRequest.self, from: data)
        var records = [Int: ControlElements.Record]()
        var value: [String: Any]
        if let filter = search.find {
          value = window.search(filter, &records)
        } else {
          value = window.attributes(&records)
        }
        if query.screenshot, CGPreflightScreenCaptureAccess(), let image = try? await screenshot(query.pid, window.id) {
          value["image"] = image.data
          value["width"] = image.width
          value["height"] = image.height
        }
        let current = try resolve(Query(pid: query.pid, path: query.path, window: window.id, screenshot: false))
        guard CFEqual(current.element, window.element), current.frame() == observed else {
          throw MacHostFailure("The selected window changed.")
        }
        ControlElements.shared.store(records, for: ticket)
        captureReply(ticket, "window", value)
      } catch {
        captureReply(ticket, "failed", ["message": error.localizedDescription])
      }
    }
  }

  static func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &result) == .success else { return nil }
    return result
  }

  static func resolve(_ query: Query) throws -> ControlWindow {
    guard AXIsProcessTrusted(), let app = NSRunningApplication(processIdentifier: query.pid),
      !app.isTerminated, (app.bundleURL?.path ?? "") == query.path,
      !ControlApplications.protected(app.localizedName ?? "", app.bundleIdentifier ?? "", query.path)
    else { throw MacHostFailure("The selected application is unavailable.") }
    let root = AXUIElementCreateApplication(query.pid)
    AXUIElementSetMessagingTimeout(root, 0.3)
    let windows = attribute(root, kAXWindowsAttribute) as? [AXUIElement] ?? []
    let focused = attribute(root, kAXFocusedWindowAttribute)
    let candidates = windows.compactMap { node -> ControlWindow? in
      var id: CGWindowID = 0
      guard windowNumber(node, &id) == .success, id != 0 else { return nil }
      return ControlWindow(
        pid: query.pid, id: id, element: node, title: attribute(node, kAXTitleAttribute) as? String ?? "")
    }
    if let requested = query.window {
      guard let window = candidates.first(where: { $0.id == requested }) else {
        throw MacHostFailure("The selected window is gone. Read the app state again.")
      }
      return window
    }
    if let focused, let window = candidates.first(where: { CFEqual($0.element, focused) }) { return window }
    guard candidates.count == 1, let window = candidates.first else {
      throw MacHostFailure("Choose a single visible window.")
    }
    return window
  }

  func frame() -> CGRect? { Self.frame(of: element) }

  static func frame(of element: AXUIElement) -> CGRect? {
    guard let position = Self.attribute(element, kAXPositionAttribute),
      let size = Self.attribute(element, kAXSizeAttribute),
      CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var rect = CGRect.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &rect.origin),
      AXValueGetValue(size as! AXValue, .cgSize, &rect.size),
      rect.width > 0, rect.height > 0, rect.width < 100000, rect.height < 100000,
      rect.origin.x.isFinite, rect.origin.y.isFinite
    else { return nil }
    return rect
  }

  private func attributes(_ records: inout [Int: ControlElements.Record]) -> [String: Any] {
    var text = [String]()
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    func visit(_ node: AXUIElement, depth: Int) {
      guard depth < 24, text.count < 400, ProcessInfo.processInfo.systemUptime < deadline else { return }
      let role = Self.attribute(node, kAXRoleAttribute) as? String ?? ""
      let name =
        Self.attribute(node, kAXTitleAttribute) as? String ?? Self.attribute(node, kAXDescriptionAttribute) as? String
        ?? ""
      let index = ControlElements.shared.index(node, in: &records)
      text.append(String(repeating: "  ", count: depth) + String(index) + " " + role + " " + String(name.prefix(256)))
      for child in Self.attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        visit(child, depth: depth + 1)
      }
    }
    visit(element, depth: 0)
    var result: [String: Any] = ["pid": pid, "window": id, "title": title, "text": text.joined(separator: "\n")]
    addBounds(&result)
    return result
  }

  private static func screenshot(_ pid: pid_t, _ id: CGWindowID) async throws -> (data: String, width: Int, height: Int)
  {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard let window = content.windows.first(where: { $0.windowID == id && $0.owningApplication?.processID == pid }),
      window.frame.width > 0, window.frame.height > 0
    else { throw MacHostFailure("The selected window disappeared.") }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    let scale = min(CGFloat(filter.pointPixelScale), 1600 / max(window.frame.width, window.frame.height))
    config.width = max(1, Int(window.frame.width * scale))
    config.height = max(1, Int(window.frame.height * scale))
    config.ignoreShadowsSingleWindow = true
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]),
      png.count < 5 * 1024 * 1024
    else { throw MacHostFailure("The screenshot is too large.") }
    return (png.base64EncodedString(), image.width, image.height)
  }
  func addBounds(_ result: inout [String: Any]) {
    if let rect = frame() {
      result["bounds"] = ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
      result["width"] = Int(rect.width)
      result["height"] = Int(rect.height)
    }
  }
}
