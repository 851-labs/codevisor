import Foundation
import Observation
import Testing

@testable import CodevisorCore

@MainActor
struct SessionEntryTests {
  private let project = UUID()

  private func chat(_ title: String, startedBy owner: ChatSession? = nil, isArchived: Bool = false) -> ChatSession {
    ChatSession(
      projectId: project, serverId: "laptop", title: title,
      createdByAgent: owner.map { AgentReference(agentId: $0.id, machineId: "laptop") }, isArchived: isArchived)
  }

  private func notifies(_ entry: SessionEntry, when change: () -> Void) -> Bool {
    let flag = Flag()
    withObservationTracking {
      _ = entry.session
      _ = entry.ownedChats
    } onChange: {
      flag.raised = true
    }
    change()
    return flag.raised
  }

  @Test("A chat's entry tells its readers about that chat's changes and no other chat's")
  func entryFollowsOnlyItsChat() {
    let list = ProjectListModel()
    var watched = chat("Watched")
    var other = chat("Other")
    list.sessions = [watched, other]
    let entry = list.sessionEntry(watched.id, serverId: "laptop")

    other.title = "Other renamed"
    #expect(!notifies(entry) { list.sessions = [watched, other] })

    watched.title = "Watched renamed"
    #expect(notifies(entry) { list.sessions = [watched, other] })
    #expect(list.session(watched.id, serverId: "laptop")?.title == "Watched renamed")
  }

  @Test("A chat's entry lists the live chats it started, so its row can show their work")
  func entryListsOwnedChats() {
    let list = ProjectListModel()
    let lead = chat("Lead")
    let helper = chat("Helper", startedBy: lead)
    let finished = chat("Finished", startedBy: lead, isArchived: true)
    list.sessions = [lead, helper, finished]

    #expect(list.sessionEntry(lead.id, serverId: "laptop").ownedChats.map(\.id) == [helper.id])
  }
}

private final class Flag: @unchecked Sendable {
  var raised = false
}
