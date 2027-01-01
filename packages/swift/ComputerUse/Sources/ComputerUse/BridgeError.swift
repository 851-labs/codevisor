import Foundation

public struct BridgeError: LocalizedError, CustomStringConvertible {
  public let message: String
  public var code: String?
  public init(_ message: String, code: String? = nil) {
    self.message = message
    self.code = code
  }
  public var errorDescription: String? { message }
  public var description: String { message }
}

package func textResult(_ text: String) -> [String: Any] {
  ["content": [["type": "text", "text": text]]]
}

package func json(_ value: Any) throws -> String {
  String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
}

package func int(_ value: Any?) -> Int? {
  (value as? NSNumber)?.intValue ?? (value as? String).flatMap(Int.init)
}

package func double(_ value: Any?) -> Double? {
  (value as? NSNumber)?.doubleValue ?? (value as? String).flatMap(Double.init)
}
