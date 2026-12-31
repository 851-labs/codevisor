#if os(iOS)
  import ScreenSharingConnection
  import SwiftUI

  public struct ScreenSharingDesktopPreview: View {
    let model: ScreenSharingPaneModel
    let isActive: Bool
    let onOpen: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var surface: ScreenSharingSurface?
    @State private var shape = ScreenSharingPreviewShape.standard

    public init(model: ScreenSharingPaneModel, isActive: Bool, onOpen: @escaping () -> Void) {
      self.model = model
      self.isActive = isActive
      self.onOpen = onOpen
    }

    public var body: some View {
      ZStack {
        Button(action: onOpen) {
          Color.clear.aspectRatio(shape.card, contentMode: .fit)
            .overlay { picture }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open Desktop")
        status
      }
      .onAppear { if isActive { attach() } }
      .onChange(of: isActive) { _, isActive in
        if isActive { attach() } else { detach() }
      }
      .onChange(of: scenePhase) { _, phase in surface?.setOnScreen(phase == .active) }
      .onDisappear(perform: detach)
    }

    private func attach() {
      guard surface == nil else { return }
      surface = model.attachPreview()
      surface?.setOnScreen(scenePhase == .active)
    }

    private func detach() {
      surface?.detach()
      surface = nil
    }

    @ViewBuilder private var picture: some View {
      if model.isViewing, let session = model.session {
        ScreenSharingPreviewPicture(session: session, shape: $shape)
          .id(ObjectIdentifier(session))
          .aspectRatio(shape.picture, contentMode: .fit)
          .allowsHitTesting(false)
      }
    }

    @ViewBuilder private var status: some View {
      if let failure = model.failure {
        VStack(spacing: 12) {
          Text(failure.sentence)
            .allowsHitTesting(false)
            .font(.subheadline)
            .multilineTextAlignment(.center)
            .foregroundStyle(.secondary)
          switch failure.action {
          case .tryAgain: Button("Try Again") { surface?.retry() }
          case .viewHere: Button("View Here", action: onOpen)
          case nil: EmptyView()
          }
        }
        .buttonStyle(.bordered)
        .padding()
      } else if !model.isViewing {
        ProgressView(model.state == .reconnecting ? "Reconnecting…" : "Connecting…")
          .allowsHitTesting(false)
      }
    }
  }
#endif
