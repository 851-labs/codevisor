import ApplicationServices
import Foundation

extension ControlWindow {
  struct SearchRequest: Decodable {
    let find: Filter?
    struct Filter: Decodable {
      let text: String
      let role: String
      let limit: Int
    }
  }

  func search(_ filter: SearchRequest.Filter, _ records: inout [Int: ControlElements.Record]) -> [String: Any] {
    var items = [[String: Any]]()
    var lines = [String]()
    var count = 0
    var truncated = false
    let deadline = ProcessInfo.processInfo.systemUptime + 3
    func visit(_ node: AXUIElement, _ ancestors: [String], _ depth: Int) {
      if truncated || depth > 64 { return }
      guard count < 20_000, ProcessInfo.processInfo.systemUptime < deadline else {
        truncated = true
        return
      }
      count += 1
      func string(_ key: String) -> String { Self.attribute(node, key) as? String ?? "" }
      let role = string(kAXRoleAttribute)
      let subrole = string(kAXSubroleAttribute)
      if role == "AXMenu" { return }
      let title = string(kAXTitleAttribute)
      let label = String((title.isEmpty ? string(kAXDescriptionAttribute) : title).prefix(256))
      if (filter.role.isEmpty || filter.role == role || filter.role == subrole) {
        let value = subrole == "AXSecureTextField" ? "" : string(kAXValueAttribute)
        let texts = [
          label, value, string(kAXHelpAttribute), string(kAXIdentifierAttribute), string(kAXPlaceholderValueAttribute),
        ]
        if filter.text.isEmpty
          || texts.contains(where: {
            $0.range(of: filter.text, options: [.caseInsensitive, .diacriticInsensitive]) != nil
          })
        {
          guard items.count < filter.limit else { truncated = true; return }
          let index = ControlElements.shared.index(node, in: &records)
          let (item, line) = Self.result(node, index, role, label, value, ancestors)
          lines.append(line)
          items.append(item)
        }
      }
      let path = label.isEmpty ? ancestors : ancestors + [label]
      for child in Self.attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
        if truncated { break }
        visit(child, path, depth + 1)
      }
    }
    visit(element, [], 0)
    var result: [String: Any] = [
      "pid": pid, "window": id, "title": title, "text": lines.joined(separator: "\n"),
      "results": ["matches": items, "searched": count, "truncated": truncated] as [String: Any],
    ]
    addBounds(&result)
    return result
  }

  private static func result(
    _ node: AXUIElement, _ index: Int, _ role: String, _ label: String, _ value: String, _ ancestors: [String]
  ) -> ([String: Any], String) {
    var item: [String: Any] = ["role": role, "index": index]
    var line = "\(index) \(role)"
    if !label.isEmpty { item["label"] = label; line += " " + label }
    if !value.isEmpty && value != label {
      item["value"] = String(value.prefix(200))
      line += " Value: " + String(value.prefix(200))
    }
    if Self.attribute(node, kAXEnabledAttribute) as? Bool == false { line += " Disabled" }
    if !ancestors.isEmpty {
      let path = ancestors.suffix(3).joined(separator: " › ")
      item["path"] = path
      line += " — in " + path
    }
    return (item, line)
  }
}
