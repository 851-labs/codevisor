import Foundation

extension SessionModel {
  func copyDisplay(from previous: SessionModel) {
    historyPaging.isPaginated = previous.historyPaging.isPaginated
    historyPaging.olderPageCursor = previous.historyPaging.olderPageCursor
    historyPaging.hasOlderPages = previous.historyPaging.hasOlderPages
    setConversation(previous.conversation)
    serverEventCursor = previous.serverEventCursor
    botLog = previous.botLog
    hasOlderBotMessages = previous.hasOlderBotMessages
  }

  func showCachedHistory(_ page: TranscriptHistoryPage) {
    guard conversation.isEmpty else { return }
    historyPaging.isPaginated = true
    historyPaging.adopt(page)
    setConversation(page.conversation)
  }
}
