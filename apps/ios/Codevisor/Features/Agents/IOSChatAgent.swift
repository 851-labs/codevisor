import CodevisorCore
import Foundation

enum IOSChatAgent: Identifiable {
  case started(ChatSession)
  case inSetup(SandboxAgentInSetup, startedFrom: String)

  var id: UUID {
    switch self {
    case let .started(chat): chat.id
    case let .inSetup(agent, _): agent.id
    }
  }

  var harnessId: String {
    switch self {
    case let .started(chat): chat.harnessId
    case let .inSetup(agent, _): agent.harnessId
    }
  }

  @MainActor
  static func all(startedBy chat: ChatSession, in environment: AppEnvironment) -> [IOSChatAgent] {
    let started = environment.projectList.children(of: chat)
    let inSetup = environment.machines.sandboxMachineProfiles.agentsInSetup(for: chat, besides: started)
    return started.map(IOSChatAgent.started) + inSetup.map { .inSetup($0, startedFrom: chat.serverId) }
  }
}
