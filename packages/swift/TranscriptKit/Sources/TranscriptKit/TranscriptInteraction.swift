import ACPKit

public struct TranscriptInteraction: Sendable, Equatable, Identifiable {
  public enum Content: Sendable, Equatable {
    case question(TranscriptQuestion)
    case pluginSetup(TranscriptPluginSetup)
    case iosBuild(IOSBuild)
  }

  public var id: String
  public var content: Content

  public init(id: String, content: Content) {
    self.id = id
    self.content = content
  }

  public var isPending: Bool {
    switch content {
    case let .question(question): question.answer == nil
    case .pluginSetup, .iosBuild: false
    }
  }

  public var isShownInTranscript: Bool {
    switch content {
    case let .question(question): question.answer?.outcome != .replied
    case .pluginSetup, .iosBuild: true
    }
  }
}
