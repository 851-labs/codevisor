public struct BotActionFailure: Equatable, Sendable {
  public let title: String
  public let message: String
}

extension AppEnvironment {
  @discardableResult
  public func setBotArchived(
    _ bot: Bot, _ isArchived: Bool, reportingTo reporter: ErrorReporter = .shared
  ) async -> BotActionFailure? {
    do {
      try await bots.setArchived(bot, isArchived)
      return nil
    } catch {
      let title = isArchived ? "Couldn't archive bot" : "Couldn't unarchive bot"
      reporter.report(title, error: error)
      return BotActionFailure(title: title, message: ErrorReporter.userFacingMessage(for: error))
    }
  }
}
