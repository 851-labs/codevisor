import Foundation

struct SandboxPackagePayload: Decodable {
  struct ChatFile: Decodable {
    var path: String
    var data: String
  }

  var workspaceName: String?
  var chatFiles: [ChatFile]
}

public struct SavedSandboxChat: Identifiable, Equatable, Sendable {
  public struct Message: Identifiable, Equatable, Sendable {
    public var id: String
    public var fromUser: Bool
    public var text: String
  }

  public var id: String
  public var title: String
  public var messages: [Message]

  static func parse(_ payload: SandboxPackagePayload) -> [SavedSandboxChat] {
    var files: [String: Data] = [:]
    for file in payload.chatFiles { files[file.path.lowercased()] = Data(base64Encoded: file.data) }
    guard let manifestData = files["manifest.json"],
      let manifest = try? JSONDecoder().decode(Manifest.self, from: manifestData)
    else { return [] }
    return manifest.chats.map { chat in
      let lines = files["\(chat.session.id.lowercased()).items.ndjson"].flatMap {
        String(data: $0, encoding: .utf8)
      }
      return SavedSandboxChat(
        id: chat.session.id, title: chat.session.title, messages: messages(in: lines ?? ""))
    }
  }

  private static func messages(in ndjson: String) -> [Message] {
    ndjson.split(separator: "\n").compactMap { line in
      guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
        let item = object["item"] as? [String: Any],
        let children = object["children"] as? [String: Any]
      else { return nil }
      let text = textOf(children)
      guard !text.isEmpty else { return nil }
      return Message(
        id: item["id"] as? String ?? UUID().uuidString,
        fromUser: item["role"] as? String == "user",
        text: text)
    }
  }

  private static func textOf(_ children: [String: Any]) -> String {
    let transcript = transcriptText(children)
    if !transcript.isEmpty { return transcript }
    return rows(children["chat_parts"])
      .filter { $0["kind"] as? String == "text" }
      .sorted { number($0["position"]) < number($1["position"]) }
      .compactMap { $0["text"] as? String }
      .joined(separator: "\n\n")
  }

  private static func transcriptText(_ children: [String: Any]) -> String {
    let entries = rows(children["transcript_entries"])
      .filter { $0["category"] as? String == "text" && ($0["parent_id"] as? String ?? "") == "" }
      .sorted { number($0["position"]) < number($1["position"]) }
      .compactMap { $0["entry_key"] as? String }
    let chunks = rows(children["transcript_text_chunks"])
    return entries.map { key in
      chunks.filter { $0["entry_key"] as? String == key }
        .sorted { order(of: $0).lexicographicallyPrecedes(order(of: $1)) }
        .compactMap { $0["text"] as? String }
        .joined()
    }
    .filter { !$0.isEmpty }
    .joined(separator: "\n\n")
  }

  private static func order(of chunk: [String: Any]) -> [Double] {
    [number(chunk["position"]), number(chunk["char_offset"])]
  }

  private static func rows(_ value: Any?) -> [[String: Any]] {
    value as? [[String: Any]] ?? []
  }

  private static func number(_ value: Any?) -> Double {
    (value as? NSNumber)?.doubleValue ?? 0
  }

  private struct Manifest: Decodable {
    struct Chat: Decodable {
      struct Session: Decodable {
        var id: String
        var title: String
      }

      var session: Session
    }

    var chats: [Chat]
  }
}
