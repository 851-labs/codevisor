import Foundation
import TranscriptKit

public enum AssistantTurnPresentation: Equatable, Sendable {
  case complete
  case response
  case activity
  case epilogue

  public var showsActivity: Bool { self == .complete || self == .activity }
  public var showsResponse: Bool { self == .complete || self == .response }
  public var showsEpilogue: Bool { showsResponse || self == .epilogue }

  public init(chromeSlice: TranscriptAssistantChromeSlice) {
    switch chromeSlice {
    case .activity: self = .activity
    case .epilogue: self = .epilogue
    }
  }
}
