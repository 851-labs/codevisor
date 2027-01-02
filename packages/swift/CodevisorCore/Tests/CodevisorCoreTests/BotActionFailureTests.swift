import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Bot actions that fail")
struct BotActionFailureTests {
  @Test("A bot that can't be archived says why, and one that can says nothing", arguments: [true, false])
  func archiving(_ isArchived: Bool) async throws {
    let client = SyncFakeServerClient(projects: [], sessions: [])
    let record = ServerBot.fixture()
    client.setBots([record])
    let environment = AppEnvironment(
      configCache: ConfigOptionCache(store: InMemoryStore()),
      settings: AppSettingsModel(store: InMemoryStore()),
      machineStore: InMemoryStore(),
      harnessService: PreviewHarnessService(),
      machineClientFactory: { _ in client })
    let bot = try #require(Bot(serverId: CodevisorMachine.local.id, record: record))
    let reporter = ErrorReporter()

    #expect(await environment.setBotArchived(bot, isArchived, reportingTo: reporter) == nil)
    #expect(reporter.entries.isEmpty)
    client.botProjectError = CodevisorServerClientError.httpStatus(409, #"{"error":"Helper is busy"}"#)
    let failure = await environment.setBotArchived(bot, isArchived, reportingTo: reporter)

    #expect(failure?.title == (isArchived ? "Couldn't archive bot" : "Couldn't unarchive bot"))
    #expect(failure?.message == "Helper is busy")
    #expect(reporter.entries.map(\.title) == [failure?.title])
  }
}
