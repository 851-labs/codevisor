import CodevisorUI
import SwiftUI
import UIKit

@MainActor @Observable
final class NewChatFlow: Identifiable {
  let id = UUID()
  let zoomsFromComposeButton: Bool
  let navigationTitle = NewChatNavigationTitleTransition()
  var composerFocusRequest: UUID? = UUID()

  init(zoomsFromComposeButton: Bool) {
    self.zoomsFromComposeButton = zoomsFromComposeButton
  }
  var requestedServerId: String?
  var target: NewChatPromotionTarget?
  private(set) var phase = NewChatPromotionState.Phase.composing
  private(set) var showsPromotionChrome = false
  @ObservationIgnored private(set) var promotion = NewChatPromotionState()
  var presentationSession: NewChatPresentationSession?
  @ObservationIgnored var promotionSurface: NewChatPromotionSurface?
  @ObservationIgnored let promotionWatchdog = NewChatPromotionWatchdog()

  var sessionId: UUID? { target?.sessionId }
  var isPromoting: Bool { phase == .animating || phase == .committing }

  @discardableResult
  func advance(_ transition: (inout NewChatPromotionState) -> Bool) -> Bool {
    guard transition(&promotion) else { return false }

    if phase != promotion.phase { phase = promotion.phase }
    if showsPromotionChrome != promotion.showsPromotionChrome {
      showsPromotionChrome = promotion.showsPromotionChrome
    }
    return true
  }

  func consumeFocusRequest(_ request: UUID) {
    guard composerFocusRequest == request else { return }
    composerFocusRequest = nil
  }
}
