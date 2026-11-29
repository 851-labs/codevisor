import Foundation
import Observation

@MainActor
@Observable
public final class SessionEntry {
  public private(set) var session: ChatSession?
  public private(set) var ownedChats: [ChatSession]

  init(session: ChatSession?, ownedChats: [ChatSession]) {
    self.session = session
    self.ownedChats = ownedChats
  }

  func update(session: ChatSession?, ownedChats: [ChatSession]) {
    if session != self.session { self.session = session }
    if ownedChats != self.ownedChats { self.ownedChats = ownedChats }
  }
}
