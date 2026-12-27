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
    transport.onRecentActivity = { [cache, chat] page in
      cache.recordActivity(page, chat: chat)
    }
    return transport
  }

  func cachedPage(through transport: ServerSessionTransport) async -> TranscriptHistoryPage? {
    guard let data = await cache.transcriptPage(of: chat) else { return nil }
    let activity = await cache.recentActivity(of: chat)
    guard let page = await Self.decodePage(data, activity: activity, through: transport) else {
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
    _ data: Data, activity: ServerTranscriptItemDetails?, through transport: ServerSessionTransport
  ) async -> TranscriptHistoryPage? {
    guard let page = try? JSONDecoder().decode(ServerTranscriptPage.self, from: data) else { return nil }

    var history = transport.historyPage(from: page)
    guard let activity,
      let index = history.conversation.firstIndex(where: { $0.id == UUID(uuidString: activity.itemId) }),
      case var .assistant(message) = history.conversation[index],
      message.turn.deferredDetailItemId == activity.itemId,
      message.turn.isGenerating || message.turn.detailRevision == activity.revision
    else { return history }
    message.turn = TranscriptDetailsLoader.applying(
      activity, events: transport.activityEvents(activity), to: message.turn)
    history.conversation[index] = .assistant(message)
    return history
  }

  @MainActor
  func audit(_ model: SessionModel) {
    cache.auditTranscript(shown: model.conversation.map(\.id), chat: chat, transport: model.transport)
  }
}
