import SwiftUI

public struct FileLightboxAddMarkupButton: View {
  private let lightbox: FileLightbox

  public init(lightbox: FileLightbox) {
    self.lightbox = lightbox
  }

  public var body: some View {
    Button(lightbox.isExportingMarkup ? "Adding…" : "Add to Chat") {
      Task { await lightbox.addMarkupToChat() }
    }
    .buttonStyle(.borderedProminent)
    .disabled(!lightbox.canAddMarkup)
    .help("Attach an annotated copy to the composer")
  }
}
