import Foundation

struct StoredNavigation: Sendable {
  let eventCursor: Int
  let projects: [Data]
  let chats: [Data]
  let workspaces: [Data]
  let panes: [Data]
  let checkouts: [Data]
}
