import Foundation

extension AppEnvironment {
  @discardableResult
  public func deleteBot(_ bot: Bot, reportingTo reporter: ErrorReporter = .shared) async -> BotActionFailure? {
    do {
      try await bots.delete(bot)
    } catch {
      let title = "Couldn't delete bot"
      reporter.report(title, error: error)
      return BotActionFailure(title: title, message: ErrorReporter.userFacingMessage(for: error))
    }
    botSections.forget(bot.id)
    do {
      try await machines.retireSandbox(forDeletedWorkspace: bot.workspaceId, on: bot.serverId)
      return nil
    } catch {
      let failure = BotActionFailure(
        title: "\(bot.name) is deleted, but its sandbox isn’t", message: Self.sandboxRemains(because: error))
      reporter.report(failure.title, message: failure.message, staysUntilDismissed: true)
      return failure
    }
  }

  private static func sandboxRemains(because error: any Error) -> String {
    if let refused = error as? SandboxDeletion.Refused { return refused.explanation }
    return "It may still be running and cost money. Check it with your sandbox provider. "
      + ErrorReporter.userFacingMessage(for: error)
  }
}
