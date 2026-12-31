import CodevisorCore
import CodevisorUI
import SwiftUI

struct FeedThreadScreen: View {
  let target: FeedThreadTarget

  var body: some View {
    FeedThreadView(target: target)
      .modifier(FeedLightboxHost())
      .navigationTitle("")
      .navigationBarTitleDisplayMode(.inline)
  }
}
