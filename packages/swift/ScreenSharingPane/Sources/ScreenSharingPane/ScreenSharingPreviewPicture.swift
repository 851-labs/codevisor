#if os(iOS)
  import ScreenSharing
  import ScreenSharingConnection
  import SwiftUI

  struct ScreenSharingPreviewPicture: UIViewRepresentable {
    let session: any ScreenSharingViewingSession
    @Binding var shape: ScreenSharingPreviewShape

    func makeCoordinator() -> ScreenSharingPreviewFrames { ScreenSharingPreviewFrames(session.frames) }

    func makeUIView(context: Context) -> UIView {
      guard
        let metal = try? ScreenSharingMetalView(
          mailbox: context.coordinator.frames, metrics: session.metrics, renderOnArrival: true)
      else {
        let label = UILabel()
        label.text = "Desktop preview unavailable"
        label.textAlignment = .center
        return label
      }
      metal.onFrameSize = { size in shape = ScreenSharingPreviewShape(screen: size) }
      return metal
    }

    func updateUIView(_ view: UIView, context: Context) {}

    static func dismantleUIView(_ view: UIView, coordinator: ScreenSharingPreviewFrames) {
      (view as? ScreenSharingMetalView)?.stop()
      coordinator.detach()
    }
  }
#endif
