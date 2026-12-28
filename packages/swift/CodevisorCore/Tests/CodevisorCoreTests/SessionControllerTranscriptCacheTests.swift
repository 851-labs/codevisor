import CodevisorClient
import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct SessionControllerTranscriptCacheTests {
  @Test("The saved page shows before the open returns, then the server's page replaces it")
  func savedPageShowsUntilServerPageArrives() async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    fixture.client.openSessionGate = gate
    defer { release.finish() }

    let connect = Task { try await fixture.controller.connect(harnessId: "codex") }
    await awaitObserved { fixture.controller.model != nil }
    #expect(fixture.userTexts() == ["saved"])

    release.finish()
    let model = try await connect.value
    #expect(model === fixture.controller.model)
    #expect(fixture.userTexts() == ["fresh"])
  }

  @Test("Verified offline presence shows either a cached chat accessory or an empty state", arguments: [true, false])
  func offlineMachine(cached: Bool) async throws {
    let remote = accountMachine("laptop")
    let fixture = try Fixture(serverId: remote.id, cached: cached)
    defer { fixture.tearDown() }
    let machines = MachineController(store: InMemoryStore(), projectList: ProjectListModel.fixture())
    let provider = signIn(machines, machines: [remote])
    let controller = fixture.controller
    controller.machines = machines
    machines.beginWaiting(for: remote.id, reason: .connecting)
    if cached {
      await awaitObserved { controller.showsCachedTranscript }
      #expect(controller.transcriptSyncStatus == .reconnecting)
    }

    provider.cloudMachines = [makeCloudMachine(deviceId: "laptop", name: "Laptop", online: false)]
    if cached {
      #expect(controller.transcriptSyncStatus == .offline)
      #expect(controller.offlineEmptyState == nil)
      #expect(fixture.userTexts() == ["saved"])
    } else {
      #expect(controller.offlineEmptyState == "Laptop")
      #expect(controller.transcriptSyncStatus == nil)
    }

    machines.cloudConnectionChanged(isConnected: false)
    #expect(machines.offlineMachineName(for: remote.id) == nil)
    provider.cloudMachines = [makeCloudMachine(deviceId: "laptop", name: "Laptop")]
    machines.markReady(for: remote.id)
    #expect(controller.offlineEmptyState == nil)
    #expect(controller.transcriptSyncStatus != .offline)
  }

  @Test("An opened chat shows its cached transcript before anything connects")
  func cachedTranscriptShowsWithoutConnecting() async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }

    await awaitObserved { fixture.controller.model != nil }

    #expect(fixture.userTexts() == ["saved"])
    #expect(fixture.controller.showsCachedTranscript)
    #expect(!fixture.controller.isReconnectingCachedTranscript)
  }

  @Test("A transcript shown while the machine was unreachable gives way to the live chat once it connects")
  func cachedDisplayFromAnUnreachableClientIsReplaced() async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }
    let machines = MachineController(store: InMemoryStore(), projectList: ProjectListModel.fixture())
    fixture.controller.machines = machines
    machines.beginWaiting(for: "local", reason: .connecting)
    fixture.client.openSessionFailure = .invalidResponse
    await awaitObserved { fixture.controller.model != nil }
    #expect(fixture.controller.isReconnectingCachedTranscript)
    let cached = fixture.controller.model
    let live = FakeSessionServerClient(sessionId: fixture.sessionId)
    live.openSessionResponse = fixture.client.openSessionResponse
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    live.openSessionGate = gate
    defer { release.finish() }

    machines.markReady(for: "local")
    fixture.controller.adoptServerClient(live, forServer: "local")
    let connect = Task { await fixture.controller.connectIfNeeded() }
    await live.openSessionRequests.wait()
    #expect(fixture.controller.isReconnectingCachedTranscript)

    release.finish()
    await connect.value
    #expect(fixture.controller.model !== cached)
    #expect(fixture.userTexts() == ["fresh"])
    #expect(!fixture.controller.showsCachedTranscript)
    #expect(!fixture.controller.isReconnectingCachedTranscript)
  }

  @Test("Reopening shows the last activity offline and the pill follows connection priority")
  func cachedActivityAndSyncStatus() async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }
    let itemID = UUID().uuidString
    let raw = fixture.cacheFixture.page(1...1, cursor: 2, hasMore: false, ids: [1: itemID])
    let json = String(decoding: raw, as: UTF8.self)
      .replacingOccurrences(of: fixture.cacheFixture.chatId.uuidString, with: fixture.sessionId.uuidString)
      .replacingOccurrences(of: "\"isGenerating\": false", with: "\"isGenerating\": true")
      .replacingOccurrences(of: "\"hasDetails\": false", with: "\"hasDetails\": true")
    let recorder = SessionCacheRecorder(cache: fixture.cache, machineId: "local", chatId: fixture.sessionId)
    fixture.cache.recordTranscriptPage(Data(json.utf8), before: nil, chat: recorder.chat)
    let transport = recorder.recordingPages(of: .init(client: fixture.client, sessionId: fixture.sessionId))
    fixture.client.transcriptDetailsByItem[itemID] = ServerTranscriptItemDetails(
      itemId: itemID, revision: 2, eventCursor: 2,
      entries: [
        ServerTranscriptEntry(
          key: "tool:test", position: 1, revision: 1,
          payload: .object([
            "sessionUpdate": .string("tool_call"), "toolCallId": .string("test"),
            "title": .string("Inspect work"), "status": .string("in_progress"),
          ]))
      ], previousBefore: "earlier")
    _ = try await transport.activityPage(itemId: itemID)
    await fixture.cache.flush()
    let reopened = SessionCacheRecorder(
      cache: try fixture.cacheFixture.makeCache(), machineId: "local", chatId: fixture.sessionId)
    let page = await reopened.cachedPage(through: transport)
    guard case let .assistant(message) = page?.conversation.last else { Issue.record("Missing cached turn"); return }
    #expect(message.turn.toolCalls.map(\.toolCallId) == ["test"])
    #expect(message.turn.earlierDetailCursor == "earlier")
    #expect(fixture.client.transcriptDetailRequestCount == 1)

    let model = try await fixture.controller.connect(harnessId: "codex")
    model.apply(.synchronization(.catchingUp))
    #expect(fixture.controller.transcriptSyncStatus == .syncing)
    model.apply(.synchronization(.reconnecting))
    #expect(fixture.controller.transcriptSyncStatus == .reconnecting)
    model.apply(.synchronization(.caughtUp))
    #expect(fixture.controller.transcriptSyncStatus == nil)
  }

  @Test("A failed open still shows the saved page")
  func failedOpenShowsSavedPage() async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }
    fixture.client.openSessionFailure = .invalidResponse

    await #expect(throws: CodevisorServerClientError.self) {
      try await fixture.controller.connect(harnessId: "codex")
    }

    #expect(fixture.userTexts() == ["saved"])
  }

  @Test("A saved page read after the server's page arrived is never shown")
  func lateSavedPageIsDropped() async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }
    let transport = ServerSessionTransport(client: fixture.client, sessionId: fixture.sessionId)
    let model = fixture.controller.makeServerSessionModel(
      transport: transport, harnessId: "codex", sessionId: fixture.sessionId)

    let load = try #require(
      fixture.controller.startCachedTranscriptLoad(
        in: model, transport: transport, sessionId: fixture.sessionId, serverId: "local",
        loadsExistingHistory: true))
    fixture.controller.supersedeCachedTranscriptLoad()
    await load.value

    #expect(fixture.controller.model == nil)
    #expect(fixture.controller.cachedTranscriptModel == nil)
    #expect(model.conversation.isEmpty)
  }

  @Test("A bot chat shows its saved messages before the open returns, then adds the server's")
  func savedBotMessagesShowUntilTheServerAnswers() async throws {
    let fixture = try Fixture(savedBotTexts: ["saved"], freshBotTexts: ["saved", "fresh"])
    defer { fixture.tearDown() }
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    fixture.client.openSessionGate = gate
    defer { release.finish() }

    let connect = Task { try await fixture.controller.connect(harnessId: "codex") }
    await awaitObserved { fixture.controller.model != nil }
    #expect(fixture.botTexts() == ["saved"])
    #expect(!fixture.controller.isAwaitingInitialHistory)

    release.finish()
    _ = try await connect.value
    #expect(fixture.botTexts() == ["saved", "fresh"])
  }

  @Test("An empty refresh leaves previously loaded bot messages available after reopening")
  func emptyRefreshKeepsBotHistory() async throws {
    let fixture = try Fixture(savedBotTexts: ["saved"], freshBotTexts: [])
    defer { fixture.tearDown() }
    await awaitObserved { fixture.controller.showsCachedTranscript }
    await fixture.controller.connectIfNeeded()

    #expect(fixture.botTexts() == ["saved"])
    #expect(await fixture.savedBotTexts() == ["saved"])
  }

  @Test("A bot chat with no saved messages keeps loading until the server's arrive, and saves them for next time")
  func botChatLoadsUntilItsMessagesArrive() async throws {
    let fixture = try Fixture(savedBotTexts: [], freshBotTexts: ["fresh"])
    defer { fixture.tearDown() }
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    fixture.client.openSessionGate = gate
    defer { release.finish() }

    let connect = Task { try await fixture.controller.connect(harnessId: "codex") }
    await awaitObserved { fixture.controller.model != nil }
    #expect(fixture.botTexts().isEmpty)
    #expect(fixture.controller.isAwaitingInitialHistory)

    release.finish()
    _ = try await connect.value
    #expect(fixture.botTexts() == ["fresh"])
    #expect(!fixture.controller.isAwaitingInitialHistory)
    #expect(await fixture.savedBotTexts() == ["fresh"])
  }

  @Test("A server that opens a bot chat without its messages is asked for them before the chat counts as loaded")
  func botMessagesAreFetchedWhenTheOpenOmitsThem() async throws {
    let fixture = try Fixture(savedBotTexts: [], freshBotTexts: nil)
    defer { fixture.tearDown() }
    fixture.client.botConversationPage = Fixture.botPage(["fetched"], sessionId: fixture.sessionId)

    _ = try await fixture.controller.connect(harnessId: "codex")

    #expect(fixture.botTexts() == ["fetched"])
    #expect(!fixture.controller.isAwaitingInitialHistory)
  }

  @Test(
    "Reconnecting without disk cache keeps the current conversation through failure and recovery",
    arguments: [false, true])
  func reconnectKeepsTheConversation(bot: Bool) async throws {
    let fixture = try Fixture()
    defer { fixture.tearDown() }
    let controller = fixture.controller
    controller.clientCache = nil
    controller.supersedeCachedTranscriptLoad()
    if bot { controller.presentBotConversation() }
    if bot {
      fixture.client.openSessionResponse?.conversation = Fixture.botPage(["hello"], sessionId: fixture.sessionId)
    }
    await controller.connectIfNeeded()
    #expect(fixture.userTexts() == ["fresh"])
    if bot { #expect(fixture.botTexts() == ["hello"]) }

    let live = FakeSessionServerClient(sessionId: fixture.sessionId)
    let (gate, release) = AsyncStream.makeStream(of: Void.self)
    live.openSessionGate = gate
    live.openSessionFailure = .invalidResponse
    controller.adoptServerClient(live, forServer: "local")
    let reconnect = Task { await controller.reconnect() }
    await live.openSessionRequests.wait()
    #expect(fixture.userTexts() == ["fresh"])
    if bot { #expect(fixture.botTexts() == ["hello"]) }
    #expect(!controller.isAwaitingInitialHistory)
    #expect(controller.isReconnectingCachedTranscript)

    release.finish()
    await reconnect.value
    #expect(!controller.isReconnectingCachedTranscript)
    #expect(fixture.userTexts() == ["fresh"])
    if bot { #expect(fixture.botTexts() == ["hello"]) }

    live.openSessionFailure = nil
    live.openSessionResponse = fixture.client.openSessionResponse
    if bot {
      live.openSessionResponse?.conversation = Fixture.botPage(["hello", "again"], sessionId: fixture.sessionId)
    }
    await controller.connectIfNeeded()
    #expect(!controller.showsCachedTranscript)
    if bot { #expect(fixture.botTexts() == ["hello", "again"]) }
  }

  @MainActor
  private final class Fixture {
    let sessionId = UUID()
    let client: FakeSessionServerClient
    let controller: SessionController
    let cacheFixture: ClientCacheFixture
    let cache: ClientCache

    init(serverId: String = "local", cached: Bool = true) throws {
      let project = Project.fromFolder(URL(fileURLWithPath: "/fixture/project"), serverId: serverId)
      cacheFixture = try ClientCacheFixture()
      cache = try cacheFixture.makeCache()
      let saved = Self.openResponse(sessionId: sessionId, project: project, text: "saved")
      if cached {
        cache.recordOpenedTranscript(saved, chat: CachedChatKey(machineId: serverId, chatId: sessionId))
      }
      client = FakeSessionServerClient(sessionId: sessionId)
      client.openSessionResponse = try JSONDecoder().decode(
        ServerSessionOpenResponse.self, from: Self.openResponse(sessionId: sessionId, project: project, text: "fresh"))
      controller = SessionController(
        project: project, configCache: ConfigOptionCache(store: InMemoryStore()), serverClient: client)
      controller.clientCache = cache
      controller.configureExistingSession(
        ChatSession(
          id: sessionId, projectId: project.id, serverId: serverId, harnessId: "codex", agentSessionId: "agent-1",
          title: "Seen before", createdAt: Date(timeIntervalSince1970: 1)))
    }

    convenience init(savedBotTexts: [String], freshBotTexts: [String]?) throws {
      try self.init()
      if !savedBotTexts.isEmpty {
        cache.recordBotConversation(.newest(Self.botPage(savedBotTexts, sessionId: sessionId)), chat: chat)
      }
      client.openSessionResponse?.conversation = freshBotTexts.map { Self.botPage($0, sessionId: sessionId) }
      controller.presentBotConversation()
    }

    var chat: CachedChatKey { CachedChatKey(machineId: "local", chatId: sessionId) }

    func botTexts() -> [String] {
      (controller.model?.transcriptBotConversation?.messages ?? []).map(\.text)
    }

    func savedBotTexts() async -> [String] {
      (await cache.botConversation(of: chat)?.messages ?? []).map(\.text)
    }

    static func botPage(_ texts: [String], sessionId: UUID) -> ServerBotConversationPage {
      let messages = texts.enumerated().map { index, text in
        ServerBotMessage(
          id: "bot-\(text)", sessionId: sessionId.uuidString.lowercased(), sequence: index + 1, sender: .bot,
          text: text, createdAt: "2026-09-08T17:45:00.000Z")
      }
      return ServerBotConversationPage(messages: messages, hasMore: false, working: false)
    }

    func userTexts() -> [String] {
      (controller.model?.conversation ?? []).compactMap { item in
        guard case .user(let user) = item else { return nil }
        return user.text
      }
    }

    func tearDown() {
      controller.model?.shutdown()
      cacheFixture.tearDown()
    }

    static func openResponse(sessionId: UUID, project: Project, text: String) -> Data {
      Data(
        """
        {
          "session": {
            "id": "\(sessionId.uuidString)", "projectId": "\(project.id.uuidString)", "serverId": "local",
            "harnessId": "codex", "agentSessionId": "agent-1", "title": "Seen before", "origin": "codevisor",
            "createdAt": "2026-09-08T17:45:00Z"
          },
          "transcript": {
            "items": [
              {
                "id": "\(UUID().uuidString)", "sessionId": "\(sessionId.uuidString)", "sequence": 0,
                "role": "user", "text": "\(text)", "createdAt": "2026-09-08T17:45:00.000Z",
                "updatedAt": "2026-09-08T17:45:00.000Z", "isGenerating": false, "hasDetails": false,
                "revision": 1
              }
            ],
            "setupActivities": [], "stateUpdates": [], "hasNewer": false, "hasMore": false, "eventCursor": 1
          }
        }
        """.utf8)
    }
  }
}
