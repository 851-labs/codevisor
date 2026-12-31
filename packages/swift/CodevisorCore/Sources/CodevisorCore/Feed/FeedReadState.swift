import Observation

@MainActor
@Observable
final class FeedReadState {
  private(set) var newSince: String?
  private var seenThreads: [FeedThread.ID: String] = [:]
  @ObservationIgnored private let preferences: ClientPreferences

  init(preferences: ClientPreferences) {
    self.preferences = preferences
  }

  var lastSeen: String { preferences.value(forKey: FeedModel.lastSeenKey, default: "") }

  func isUnread(_ thread: FeedThread) -> Bool {
    guard let newsAt = thread.newsAt else { return false }

    return newsAt > lastSeen && newsAt > seenThreads[thread.id, default: ""]
  }

  func see(_ threads: [FeedThread], whileReading: Bool) {
    guard let newest = threads.map(\.bumpedAt).max(), newest > lastSeen else { return }

    let keepsDivider = whileReading && newSince != nil
    if !keepsDivider, threads.contains(where: isUnread) { newSince = lastSeen.isEmpty ? nil : lastSeen }
    preferences.set(newest, forKey: FeedModel.lastSeenKey)
    seenThreads = [:]
  }

  func see(_ thread: FeedThread) {
    seenThreads[thread.id] = thread.newsAt
  }

  func leave() {
    newSince = nil
  }
}
