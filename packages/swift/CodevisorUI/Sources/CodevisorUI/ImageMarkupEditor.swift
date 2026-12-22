import SwiftUI

struct ImageMarkupEditor<Preview: View>: View {
  let markup: ImageMarkup?
  @ViewBuilder let preview: () -> Preview

  var body: some View {
    VStack(spacing: 0) {
      GeometryReader { geometry in
        let size = previewSize(in: geometry.size)
        let interactive = markup == nil || (markup?.isMoving == true && markup?.isExporting == false)
        preview()
          .frame(width: size.width, height: size.height)
          .opacity(markup == nil || markup?.modelSize != nil ? 1 : 0)
          .allowsHitTesting(interactive)
          .accessibilityHidden(!interactive)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      .overlay {
        if let markup { canvas(markup).allowsHitTesting(!markup.isMoving) }
      }
      if let markup, markup.canvas != nil { footer(markup) }
    }
    .disabled(markup?.isExporting == true)
  }

  private func previewSize(in bounds: CGSize) -> CGSize {
    guard let size = markup?.modelSize else { return bounds }
    let scale = max(0, min((bounds.width - 24) / size.width, (bounds.height - 24) / size.height))
    return CGSize(width: size.width * scale, height: size.height * scale)
  }

  @ViewBuilder
  private func canvas(_ markup: ImageMarkup) -> some View {
    switch markup.phase {
    case .loading:
      ProgressView("Preparing markup…")
    case .unavailable:
      ContentUnavailableView(
        "Couldn’t capture this view", systemImage: "photo.badge.exclamationmark",
        description: Text("Cancel and try again once the preview has loaded."))
    case let .editing(image), let .exporting(image):
      ImageMarkupCanvas(image: image, markup: markup)
        .padding(12)
    }
  }

  @ViewBuilder
  private func footer(_ markup: ImageMarkup) -> some View {
    if let error = markup.error {
      Label(error, systemImage: "exclamationmark.triangle")
        .foregroundStyle(.secondary)
        .padding(8)
    }
    Divider()
    if let video = markup.video, video.canScrub {
      FileVideoScrubber(video: video)
        .task(id: video.time) { await markup.updateFrame() }
    }
    ImageMarkupToolbar(markup: markup)
  }
}

private struct ImageMarkupCanvas: View {
  let image: CGImage
  let markup: ImageMarkup
  @State private var pending: ImageMarkupStroke?
  @GestureState private var drawing = false

  var body: some View {
    Image(decorative: image, scale: 1)
      .resizable()
      .scaledToFit()
      .opacity(markup.isModel ? 0 : 1)
      .overlay {
        GeometryReader { geometry in
          let scale = CGFloat(image.width) / max(1, geometry.size.width)
          strokes(scale: scale)
            .contentShape(Rectangle())
            .gesture(draw(scale: scale))
            #if os(macOS)
              .pointerStyle(.rectSelection)
            #endif
        }
      }
      .clipped()
      .accessibilityLabel("Draw on image")
      .onChange(of: drawing) { if !drawing { pending = nil } }
  }

  private func strokes(scale: CGFloat) -> some View {
    let strokes = markup.strokes
    let active = pending
    return Canvas { context, _ in
      context.withCGContext { graphics in
        graphics.scaleBy(x: 1 / scale, y: 1 / scale)
        for stroke in strokes { stroke.draw(in: graphics) }
        active?.draw(in: graphics)
      }
    }
  }

  private func draw(scale: CGFloat) -> some Gesture {
    DragGesture(minimumDistance: 0)
      .updating($drawing) { _, active, _ in active = true }
      .onChanged { value in
        if pending == nil {
          pending = ImageMarkupStroke(
            tool: markup.tool, ink: markup.ink, width: max(1, 3 * scale),
            start: pixel(value.startLocation, scale: scale))
        }
        pending?.extend(to: pixel(value.location, scale: scale))
      }
      .onEnded { value in
        guard var stroke = pending else { return }
        stroke.extend(to: pixel(value.location, scale: scale))
        markup.append(stroke)
        pending = nil
      }
  }

  private func pixel(_ point: CGPoint, scale: CGFloat) -> CGPoint {
    CGPoint(
      x: min(max(0, point.x * scale), CGFloat(image.width)),
      y: min(max(0, point.y * scale), CGFloat(image.height)))
  }
}
