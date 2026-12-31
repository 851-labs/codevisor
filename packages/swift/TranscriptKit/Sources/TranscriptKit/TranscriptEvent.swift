import Foundation

public struct TranscriptEvent: Sendable, Equatable {
  public static let agentMessageType = "session.message"
  public static let threadMessageType = "thread.message"
  static let digestType = "session.digest"

  public let type: String
  public let attributes: [String: String]
  public let body: String

  public init(type: String, attributes: [String: String] = [:], body: String) {
    self.type = type
    self.attributes = attributes
    self.body = body
  }

  public subscript(attribute name: String) -> String? {
    attributes[name]
  }

  public var kind: TranscriptEventKind {
    TranscriptEventKind(type: type)
  }

  var count: Int {
    guard type == Self.digestType else { return 1 }
    return self[attribute: "count"].flatMap(Int.init) ?? 1
  }

  public var threadID: String? {
    kind == .threadMessage ? self[attribute: "threadId"] : nil
  }
}
