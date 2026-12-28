import SwiftUI

nonisolated struct WorkspaceNavigationTitle: Equatable {
  let title: String
  let subtitle: String

  static func subtitle(branch: String?, machineName: String?) -> String {
    [branch, machineName]
      .compactMap { $0 }
      .filter { !$0.isEmpty }
      .joined(separator: " · ")
  }
}

@Observable
final class NewChatNavigationTitleTransition {
  private(set) var title: WorkspaceNavigationTitle?
  @ObservationIgnored private(set) var isAnimating = false

  func animate(to title: WorkspaceNavigationTitle, duration: TimeInterval, completion: @escaping () -> Void) {
    guard duration > 0 else {
      self.title = title
      completion()
      return
    }

    isAnimating = true
    IOSNavigationDiagnostics.record("newChat.navigationTitle.started")
    withAnimation(.easeInOut(duration: duration), completionCriteria: .removed) {
      self.title = title
    } completion: {
      self.isAnimating = false
      IOSNavigationDiagnostics.record("newChat.navigationTitle.finished")
      completion()
    }
  }
}
