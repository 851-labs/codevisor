import AppKit
import ApplicationServices

struct ControlInput: Decodable, Sendable {
  struct Bounds: Decodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
  }
  struct Arguments: Decodable {
    let key: String?
    let keys: [String]?
    let text: String?
    let x: Double?
    let y: Double?
    let fromX: Double?
    let fromY: Double?
    let toX: Double?
    let toY: Double?
    let direction: String?
    let pages: Double?
    let button: String?
    let mouseButton: String?
    let elementId: Int?
    let clickCount: Int?
    let elementIndex: Int?
    let value: ControlValue?
    let expanded: Bool?
    let html: String?
  }
  let owner: UInt64
  let pid: pid_t
  let path: String
  let window: CGWindowID
  let bounds: Bounds
  let width: Double
  let height: Double
  let tool: String
  let mode: String
  let args: Arguments

  @MainActor private static var pending: [UInt64: Task<Void, Never>] = [:]

  @MainActor static func cancel(_ ticket: UInt64) {
    if ticket == 0 {
      for task in pending.values { task.cancel() }
      pending.removeAll()
    } else {
      pending.removeValue(forKey: ticket)?.cancel()
    }
  }

  @MainActor static func run(_ ticket: UInt64, _ data: Data) {
    pending[ticket] = Task.detached {
      do {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let request = try decoder.decode(Self.self, from: data)
        let result = try request.apply(ticket, data, decoder)
        try Task.checkCancellation()
        captureReply(ticket, result)
      } catch {
        if !Task.isCancelled { captureReply(ticket, "failed", ["message": error.localizedDescription]) }
      }
      await MainActor.run { _ = pending.removeValue(forKey: ticket) }
    }
  }

  func check() throws {
    try Task.checkCancellation()
    let query = ControlWindow.Query(pid: pid, path: path, window: window, screenshot: false)
    let target = try ControlWindow.resolve(query)
    guard let rect = target.frame(), rect == bounds.rect else {
      throw MacHostFailure("The window moved or resized. Read the app state again.")
    }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.3)
    let children = ControlWindow.attribute(target.element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    let sheet = children.contains { ControlWindow.attribute($0, kAXRoleAttribute) as? String == "AXSheet" }
    guard !sheet, let focused = ControlWindow.attribute(app, kAXFocusedWindowAttribute),
      CFEqual(focused, target.element),
      (ControlWindow.attribute(target.element, "AXSheets") as? [AXUIElement] ?? []).isEmpty
    else {
      throw MacHostFailure("The window lost focus or a sheet opened. Read the app state again.")
    }
    if mode == "foreground", NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
      throw MacHostFailure("Bring the chosen app to the foreground before sending input.")
    }
    try Task.checkCancellation()
  }

  private struct SelectionRequest: Decodable { let args: ControlSelection }

  private func apply(_ ticket: UInt64, _ data: Data, _ decoder: JSONDecoder) throws -> String {
    if let index = args.elementIndex ?? args.elementId {
      if tool == "select_text" {
        let selection = try decoder.decode(SelectionRequest.self, from: data).args
        return try select(index, selection) ? "confirmed" : "accessibility"
      }
      if tool == "paste_text" || tool == "type_text" {
        try focus(index)
        if tool == "paste_text" { return try paste() }
        guard let text = args.text else { throw MacHostFailure("text is required") }
        try typeText(text, pid: pid)
        return "delivered"
      }
      return try performElement(index) ? "confirmed" : "accessibility"
    }
    if tool == "paste_text" { return try paste() }
    try perform(ticket)
    return "delivered"
  }

  private func perform(_ ticket: UInt64) throws {
    try check()
    guard args.elementIndex == nil, args.elementId == nil else {
      throw MacHostFailure("Use screenshot coordinates for this window.")
    }
    switch tool {
    case "type_text":
      guard let text = args.text else { throw MacHostFailure("text is required") }
      try typeText(text, pid: pid)
    case "press_key":
      let keys = args.keys ?? args.key.map { [$0] } ?? []
      guard (1...32).contains(keys.count), args.keys == nil || args.key == nil else {
        throw MacHostFailure("Supply key or a sequence of 1–32 keys.")
      }
      for key in keys { try validateKey(key) }
      for key in keys { try keyPress(key, pid: pid) }
    case "click", "drag", "scroll": try pointer(ticket)
    default: throw MacHostFailure("Unsupported input.")
    }
  }
}
