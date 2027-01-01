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
  func performElement(_ index: Int) throws {
    try check()
    let target = try ControlWindow.resolve(.init(pid: pid, path: path, window: window, screenshot: false))
    let node = try ControlElements.shared.resolve(index, ticket: owner, window: target.element)
    let error: AXError
    switch tool {
    case "click":
      guard (args.clickCount ?? 1) == 1, (args.button ?? "left") == "left",
        (args.mouseButton ?? "left") == "left", args.x == nil, args.y == nil
      else { throw MacHostFailure("Choose a single press or use screenshot coordinates.") }
      try check()
      error = AXUIElementPerformAction(node, kAXPressAction as CFString)
    case "set_value":
      guard let value = args.value else { throw MacHostFailure("A value is required.") }
      let next = try value.matching(ControlWindow.attribute(node, kAXValueAttribute))
      try check()
      error = AXUIElementSetAttributeValue(node, kAXValueAttribute as CFString, next)
    default: throw MacHostFailure("This action requires screenshot coordinates.")
    }
    guard error == .success else {
      throw MacHostFailure("The control did not accept the action. Read the app state again.")
    }
  }
}
