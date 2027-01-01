import ApplicationServices
import Foundation

enum ControlValue: Decodable, Sendable {
  case text(String), number(Double), flag(Bool)

  init(from decoder: Decoder) throws {
    let source = try decoder.singleValueContainer()
    if let flag = try? source.decode(Bool.self) {
      self = .flag(flag)
    } else if let number = try? source.decode(Double.self) {
      self = .number(number)
    } else {
      self = .text(try source.decode(String.self))
    }
  }

  func matching(_ current: CFTypeRef?) throws -> CFTypeRef {
    switch self {
    case .text(let text) where current is String: return text as CFString
    case .number(let number) where current is NSNumber && number.isFinite: return NSNumber(value: number)
    case .flag(let flag) where current is NSNumber: return NSNumber(value: flag)
    default: throw MacHostFailure("The value type does not match the selected control.")
    }
  }
}

extension ControlInput {
  func element(_ index: Int) throws -> AXUIElement {
    try check()
    let target = try ControlWindow.resolve(.init(pid: pid, path: path, window: window, screenshot: false))
    return try ControlElements.shared.resolve(index, ticket: owner, window: target.element)
  }

  func focus(_ index: Int) throws {
    let node = try element(index)
    let app = AXUIElementCreateApplication(pid)
    if let focused = ControlWindow.attribute(app, kAXFocusedUIElementAttribute), CFEqual(focused, node) { return }
    guard AXUIElementSetAttributeValue(node, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
      let selected = ControlWindow.attribute(app, kAXFocusedUIElementAttribute), CFEqual(selected, node)
    else { throw MacHostFailure("Could not focus the selected control.") }
    try check()
  }

  func performElement(_ index: Int) throws -> Bool {
    let node = try element(index)
    switch tool {
    case "click":
      guard (args.clickCount ?? 1) == 1, (args.button ?? "left") == "left",
        (args.mouseButton ?? "left") == "left", args.x == nil, args.y == nil
      else { throw MacHostFailure("Choose a single press or use screenshot coordinates.") }
      try check()
      guard AXUIElementPerformAction(node, kAXPressAction as CFString) == .success else {
        throw MacHostFailure("The control did not accept the press. Read the app state again.")
      }
      return false
    case "set_value":
      guard let value = args.value else { throw MacHostFailure("A value is required.") }
      let next = try value.matching(ControlWindow.attribute(node, kAXValueAttribute))
      return try set(node, kAXValueAttribute, next)
    case "set_expanded":
      guard let expanded = args.expanded else { throw MacHostFailure("The expanded state is required.") }
      return try expand(node, expanded)
    default: throw MacHostFailure("This action requires screenshot coordinates.")
    }
  }

  private func expand(_ node: AXUIElement, _ expanded: Bool) throws -> Bool {
    var writable = DarwinBoolean(false)
    if AXUIElementIsAttributeSettable(node, kAXDisclosingAttribute as CFString, &writable) == .success,
      writable.boolValue
    {
      return try set(node, kAXDisclosingAttribute, NSNumber(value: expanded))
    }
    if ControlWindow.attribute(node, kAXRoleAttribute) as? String == kAXDisclosureTriangleRole,
      let current = ControlWindow.attribute(node, kAXValueAttribute) as? NSNumber
    {
      if current.boolValue == expanded { return true }
      try check()
      guard AXUIElementPerformAction(node, kAXPressAction as CFString) == .success else {
        throw MacHostFailure("The disclosure triangle did not accept the press. Read the app state again.")
      }
      return (ControlWindow.attribute(node, kAXValueAttribute) as? NSNumber)?.boolValue == expanded
    }
    return try set(node, kAXExpandedAttribute, NSNumber(value: expanded))
  }

  private func set(_ node: AXUIElement, _ key: String, _ value: CFTypeRef) throws -> Bool {
    try check()
    guard AXUIElementSetAttributeValue(node, key as CFString, value) == .success else {
      throw MacHostFailure("The control did not accept the new value. Read the app state again.")
    }
    guard let actual = ControlWindow.attribute(node, key) else { return false }
    return CFEqual(actual, value)
  }

  func select(_ index: Int, _ selection: ControlSelection) throws -> Bool {
    let node = try element(index)
    guard let text = ControlWindow.attribute(node, kAXValueAttribute) as? String else {
      throw MacHostFailure("The control does not expose editable text.")
    }
    let range = try selection.range(in: text)
    var proposed = CFRange(location: range.location, length: range.length)
    try check()
    guard let value = AXValueCreate(.cfRange, &proposed),
      ControlWindow.attribute(node, kAXValueAttribute) as? String == text,
      AXUIElementSetAttributeValue(node, kAXSelectedTextRangeAttribute as CFString, value) == .success
    else { throw MacHostFailure("Could not select the requested text. Read the app state again.") }
    var actual = CFRange(location: 0, length: 0)
    guard let raw = ControlWindow.attribute(node, kAXSelectedTextRangeAttribute),
      CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue, .cfRange, &actual)
    else { return false }
    return actual.location == range.location && actual.length == range.length
  }
}
