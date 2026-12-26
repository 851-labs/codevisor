import Foundation
import Observation
import CodevisorCore
import ACPKit

extension SessionStore {
  func isInProgress(_ session: ChatSession) -> Bool {
    environment.machines.sandboxPower(forMachineId: session.serverId) == nil && hasActiveTurn(session)
  }

  func hasActiveTurn(_ session: ChatSession) -> Bool {
    guard let controller = controllers[SessionKey(session)] else {
      return session.sidebarState == .inProgress
    }
    return Self.isInProgress(controller)
  }

  static func isActivelyWorking(_ controller: SessionController) -> Bool {
    (controller.isSending && !controller.isAwaitingAnswer)
      || controller.isSettingUp
  }

  static func isInProgress(_ controller: SessionController) -> Bool {
    controller.pendingUserMessage != nil
      || isActivelyWorking(controller)
  }

  func isSettingUp(_ session: ChatSession) -> Bool {
    controllers[SessionKey(session)]?.isSettingUp == true
  }

  func isWaitingOnUser(_ session: ChatSession) -> Bool {
    guard let controller = controllers[SessionKey(session)] else {
      return session.actionRequired
    }
    return session.actionRequired
      || controller.pendingQuestion != nil
      || controller.pendingPlanApproval
  }
}
