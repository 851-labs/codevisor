import Foundation

struct SessionCacheRecorder: Sendable {
  let cache: ClientCache
  let chat: CachedChatKey

  init(cache: ClientCache, machineId: String, chatId: UUID) {
    self.cache = cache
    self.chat = CachedChatKey(machineId: machineId, chatId: chatId)
  }

  func recordingPages(of transport: ServerSessionTransport) -> ServerSessionTransport {
    var transport = transport
    transport.onPageReceived = { [cache, chat] data, before in
      cache.recordTranscriptPage(data, before: before, chat: chat)
    }
    return transport
  }

  func cachedPage(through transport: ServerSessionTransport) async -> TranscriptHistoryPage? {
    guard let data = await cache.transcriptPage(of: chat) else { return nil }
    guard let page = await Self.decodePage(data, through: transport) else {
      cache.forgetTranscript(chat)
      return nil
    }
    return page.conversation.isEmpty ? nil : page
  }

  func cachedBotConversation() async -> CachedBotConversation? {
    await cache.botConversation(of: chat)
  }

  func record(_ update: BotConversationUpdate) {
    cache.recordBotConversation(update, chat: chat)
  }

  func recordOpened(_ data: Data) {
    cache.recordOpenedTranscript(data, chat: chat)
  }

  func recordQueuedSends(_ unsent: [SendQueue.Unsent]) {
    cache.recordQueuedSends(unsent.map(CachedQueuedSend.init), chat: chat)
  }

  @concurrent
  private static func decodePage(
    _ data: Data, through transport: ServerSessionTransport
  ) async -> TranscriptHistoryPage? {
    guard let page = try? JSONDecoder().decode(ServerTranscriptPage.self, from: data) else { return nil }

    return transport.historyPage(from: page)
  }

  @MainActor
  func audit(_ model: SessionModel) {
    cache.auditTranscript(shown: model.conversation.map(\.id), chat: chat, transport: model.transport)
  }
}
