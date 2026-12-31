import CodevisorCore
import SwiftUI

struct FeedPage: View {
  let isShown: Bool
  let close: () -> Void
  @Environment(AppEnvironment.self) private var environment
  @ClientPreference(FeatureFlag.feed.preferenceKey, default: false) private var isEnabled
  @State private var wasShown = false

  var body: some View {
    ZStack {
      if isShown || wasShown { FeedDetail().feedLayer(isShown: isShown) }
      if isShown { Color.clear.navigationTitle(environment.feed.openThread == nil ? "Feed" : "") }
    }
    .onChange(of: isShown, initial: true) {
      if isShown { wasShown = true } else { environment.feed.leave() }
    }
    .onChange(of: isEnabled) {
      if !isEnabled { turnOff() }
    }
  }

  private func turnOff() {
    wasShown = false
    environment.feed.openThread = nil
    if isShown { close() }
  }
}
