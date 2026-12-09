import Foundation
import Testing

@testable import CodevisorCore

@Suite("Reading a destroyed sandbox's saved chats on a phone")
struct SavedSandboxChatTests {
  private func file(_ path: String, _ text: String) -> SandboxPackagePayload.ChatFile {
    SandboxPackagePayload.ChatFile(path: path, data: Data(text.utf8).base64EncodedString())
  }

  private func json(_ value: [String: Any]) -> String {
    String(data: (try? JSONSerialization.data(withJSONObject: value)) ?? Data(), encoding: .utf8) ?? ""
  }

  @Test("Each chat reads as its prompts and the agent's replies, in order")
  func readsChats() {
    let user = json([
      "item": ["id": "u1", "role": "user"],
      "children": ["chat_parts": [["kind": "text", "position": 0, "text": "Create notes.txt"]]],
    ])
    let agent = json([
      "item": ["id": "a1", "role": "assistant"],
      "children": [
        "transcript_entries": [
          ["entry_key": "e1", "category": "text", "parent_id": ""],
          ["entry_key": "t1", "category": "tool", "parent_id": ""],
        ],
        "transcript_text_chunks": [
          ["entry_key": "e1", "position": 1, "char_offset": 7, "text": " it."],
          ["entry_key": "e1", "position": 0, "char_offset": 0, "text": "Created"],
          ["entry_key": "t1", "position": 0, "char_offset": 0, "text": "ls"],
        ],
      ],
    ])
    let tool = #"{"item":{"id":"x1","role":"assistant"},"children":{}}"#
    let payload = SandboxPackagePayload(
      workspaceName: "Notes",
      chatFiles: [
        file("manifest.json", #"{"chats":[{"session":{"id":"CHAT-1","title":"Make notes"}}]}"#),
        file("chat-1.items.ndjson", [user, agent, tool].joined(separator: "\n")),
      ])

    let chats = SavedSandboxChat.parse(payload)

    #expect(chats.map(\.title) == ["Make notes"])
    #expect(chats.first?.messages.map(\.text) == ["Create notes.txt", "Created it."])
    #expect(chats.first?.messages.map(\.fromUser) == [true, false])
  }
}
