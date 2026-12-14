import SwiftUI
import UIKit

struct VoiceCallActivityAvatar: View {
  let mascot: Data?
  let size: CGFloat

  var body: some View {
    if let picture = mascot.flatMap(UIImage.init(data:)) {
      Image(uiImage: picture)
        .resizable()
        .interpolation(.high)
        .scaledToFit()
        .frame(width: size, height: size)
        .accessibilityLabel("Call")
    } else {
      VoiceCallActivitySymbol()
    }
  }
}
