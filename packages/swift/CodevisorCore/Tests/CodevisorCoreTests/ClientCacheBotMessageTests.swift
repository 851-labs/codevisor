import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

@Suite("Client cache bot messages")
struct ClientCacheBotMessageTests {
  @Test("A bot chat's newest messages, an older page, and a message that arrived live read back as one conversation")
  func pagesAndLiveMessagesStitchTogether() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let cache = try fixture.makeCache()
    cache.recordOpenedTranscript(fixture.opened(10...14, cursor: 50, hasMore: false), chat: fixture.chat)

    cache.recordBotConversation(.newest(page(5...8, hasMore: true)), chat: fixture.chat)
    cache.recordBotConversation(.older(page(2...4, hasMore: false), before: 5), chat: fixture.chat)
    cache.recordBotConversation(.message(message(9)), chat: fixture.chat)

    let cached = try #require(await cache.botConversation(of: fixture.chat))
    #expect(cached.messages.map(\.sequence) == Array(2...9))
    #expect(!cached.hasOlder)
  }

  @Test("A refresh drops messages the server no longer has, and replaces saved messages it no longer overlaps")
  func refreshesFollowTheServer() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let cache = try fixture.makeCache()
    cache.recordOpenedTranscript(fixture.opened(10...14, cursor: 50, hasMore: false), chat: fixture.chat)
    cache.recordBotConversation(.newest(page(5...8, hasMore: true)), chat: fixture.chat)

    cache.recordBotConversation(.newest(page([6, 8, 9], hasMore: true)), chat: fixture.chat)
    let trimmed = try #require(await cache.botConversation(of: fixture.chat))
    cache.recordBotConversation(.newest(page(30...32, hasMore: true)), chat: fixture.chat)
    let replaced = try #require(await cache.botConversation(of: fixture.chat))

    #expect(trimmed.messages.map(\.sequence) == [5, 6, 8, 9])
    #expect(trimmed.hasOlder)
    #expect(replaced.messages.map(\.sequence) == [30, 31, 32])
    #expect(replaced.hasOlder)
  }

  @Test("Only the newest messages are kept, and the rest are known to be on the server")
  func keepsTheNewestMessages() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let cache = try fixture.makeCache()
    let newest = BotMessageCacheTables.maxMessagesPerChat + 5
    cache.recordOpenedTranscript(fixture.opened(10...14, cursor: 50, hasMore: false), chat: fixture.chat)

    cache.recordBotConversation(.newest(page(1...newest, hasMore: false)), chat: fixture.chat)

    let cached = try #require(await cache.botConversation(of: fixture.chat))
    #expect(cached.messages.map(\.sequence) == Array(6...newest))
    #expect(cached.hasOlder)
  }

  @Test("Bot messages are saved only for a chat whose transcript is saved, and leave the cache with it")
  func messagesFollowTheirTranscript() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let cache = try fixture.makeCache()
    let neverOpened = CachedChatKey(machineId: "local", chatId: UUID())
    cache.recordOpenedTranscript(fixture.opened(10...14, cursor: 50, hasMore: false), chat: fixture.chat)
    cache.recordBotConversation(.newest(page(1...3, hasMore: false)), chat: fixture.chat)

    cache.recordBotConversation(.newest(page(1...3, hasMore: false)), chat: neverOpened)
    let saved = await cache.botConversation(of: fixture.chat)
    cache.forgetTranscript(fixture.chat)

    #expect(await cache.botConversation(of: neverOpened) == nil)
    #expect(saved?.messages.map(\.sequence) == [1, 2, 3])
    #expect(await cache.botConversation(of: fixture.chat) == nil)
  }

  private func page(_ sequences: ClosedRange<Int>, hasMore: Bool) -> ServerBotConversationPage {
    page(Array(sequences), hasMore: hasMore)
  }

  private func page(_ sequences: [Int], hasMore: Bool) -> ServerBotConversationPage {
    ServerBotConversationPage(messages: sequences.map(message), hasMore: hasMore, working: false)
  }

  private func message(_ sequence: Int) -> ServerBotMessage {
    ServerBotMessage(
      id: "message-\(sequence)", sessionId: "chat", sequence: sequence, sender: .bot, text: "message \(sequence)",
      createdAt: "2026-09-08T17:45:00.000Z")
  }
}
