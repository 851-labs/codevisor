import Foundation
import Observation

@MainActor
@Observable
public final class FeedDraft: Identifiable {
  public static let textLimit = 280
  public static let mediaLimit = 4

  public var text = "" { didSet { failure = nil } }
  public private(set) var isPosting = false
  public private(set) var failure: String?
  public internal(set) var replyTo: ServerFeedPost?
  @ObservationIgnored public private(set) lazy var attachments = ComposerAttachments(
    files: .temporary(),
    client: { [weak self] in self?.uploadClient },
    uploadLimitBytes: { [weak self] in self?.uploadLimitBytes ?? MachineStatus.legacyUploadLimitBytes },
    onChange: {},
    reportFailure: { [weak self] in self?.failure = $0 },
    rememberPreview: { _, _ in }
  )
  @ObservationIgnored private var postId = FeedDraft.newId()
  @ObservationIgnored private var uploadMachineId: String?
  @ObservationIgnored private var chosen: [String: ServerFeedPerson] = [:]
  @ObservationIgnored private weak var feed: FeedModel?

  init(feed: FeedModel) {
    self.feed = feed
  }

  public var charactersLeft: Int { Self.textLimit - trimmedText.unicodeScalars.count }

  public var isEmpty: Bool { trimmedText.isEmpty && attachments.items.isEmpty }

  public var canPost: Bool { !isPosting && !isEmpty && charactersLeft >= 0 }

  public var mediaLeft: Int { max(0, Self.mediaLimit - attachments.items.count) }

  public func attach(_ urls: [URL]) {
    let showable = urls.filter(AttachmentFileStager.isImageOrVideo)
    failure = showable.count == urls.count ? nil : "Only images and videos can be added to a post."
    attachments.attachFileURLs(Array(showable.prefix(mediaLeft)))
  }

  public func attachImage(_ data: Data, mimeType: String) {
    guard mediaLeft > 0 else { return }

    attachments.attachImageData(data, mimeType: mimeType)
  }

  public func isMentioning(before caret: String.Index?) -> Bool {
    typedMention(before: caret) != nil
  }

  public func suggestions(before caret: String.Index?) -> [ServerFeedPerson] {
    guard let typed = typedMention(before: caret) else { return [] }

    let wanted = FeedMention.handle(of: text[typed])
    let people = (feed?.people ?? []).filter { FeedMention.matches($0, typed: wanted) }
    let first = people.filter { $0.handle.lowercased().hasPrefix(wanted) }
    let rest = people.filter { !$0.handle.lowercased().hasPrefix(wanted) }
    return first + rest
  }

  public func mention(_ person: ServerFeedPerson, before caret: String.Index?) -> String.Index {
    guard let typed = typedMention(before: caret) else { return text.endIndex }

    let mention = "@\(person.handle) "
    let start = text.distance(from: text.startIndex, to: typed.lowerBound)
    text.replaceSubrange(typed, with: mention)
    chosen[person.handle.lowercased()] = person
    return text.index(text.startIndex, offsetBy: start + mention.count)
  }

  @discardableResult
  public func post() async -> ServerFeedPost? {
    guard canPost, let feed else { return nil }
    guard let machineId = feed.postingMachine(replyingTo: replyTo) else {
      failure = "Connect one of your machines to post."
      return nil
    }

    isPosting = true
    defer { isPosting = false }
    if let uploadMachineId, uploadMachineId != machineId {
      self.uploadMachineId = machineId
      attachments.reuploadAllAttachments()
    }
    guard let media = await attachments.collectAttachmentsForSend() else { return nil }

    do {
      let post = try await feed.publish(request(with: media), on: machineId)
      clear()
      return post
    } catch {
      failure = humanServerErrorMessage(error, fallback: "Your post wasn't sent. Try again.")
      return nil
    }
  }

  private var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  private var uploadClient: (any CodevisorServerClienting)? {
    guard let feed else { return nil }

    if uploadMachineId == nil { uploadMachineId = feed.postingMachine(replyingTo: replyTo) }
    return uploadMachineId.map(feed.client(for:))
  }

  private var uploadLimitBytes: Int? {
    guard let feed, let machineId = uploadMachineId ?? feed.postingMachine(replyingTo: replyTo) else { return nil }

    return feed.uploadLimitBytes(on: machineId)
  }

  private func typedMention(before caret: String.Index?) -> Range<String.Index>? {
    FeedMention.typed(in: text, before: min(caret ?? text.endIndex, text.endIndex))
  }

  private func request(with media: [Attachment]) -> ServerCreateFeedPostRequest {
    ServerCreateFeedPostRequest(
      id: postId, text: trimmedText, replyToId: replyTo?.id,
      media: media.map { .init(fileId: $0.fileId) }, mentions: mentionedPeople)
  }

  private var mentionedPeople: [ServerFeedPerson] {
    FeedMention.handles(in: trimmedText).sorted().compactMap { handle in
      chosen[handle] ?? feed?.people.first { $0.handle.lowercased() == handle }
    }
  }

  private func clear() {
    text = ""
    failure = nil
    chosen = [:]
    postId = Self.newId()
    uploadMachineId = nil
    for attachment in attachments.items { attachments.removeAttachment(id: attachment.id) }
  }

  private static func newId() -> String { UUID().uuidString.lowercased() }
}
