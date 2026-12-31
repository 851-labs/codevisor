import CodevisorUI
import SwiftUI

struct FeedLightboxHost: ViewModifier {
  @State private var lightbox = FileLightbox()

  func body(content: Content) -> some View {
    content
      .environment(\.fileLightbox, lightbox)
      .fileLightboxSheet(lightbox)
  }
}
