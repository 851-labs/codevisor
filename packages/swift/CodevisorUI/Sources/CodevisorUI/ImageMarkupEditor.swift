import SwiftUI

struct ImageMarkupEditor: View {
  let markup: ImageMarkup

  var body: some View {
    switch markup.phase {
    case .loading:
      ProgressView("Preparing image…")
    case .unavailable:
      ContentUnavailableView("Can’t mark up this image", systemImage: "photo.badge.exclamationmark")
    case let .editing(image), let .exporting(image):
      VStack(spacing: 0) {
        ImageMarkupCanvas(image: image, markup: markup)
          .padding(12)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        if let error = markup.error {
          Label(error, systemImage: "exclamationmark.triangle")
            .foregroundStyle(.secondary)
            .padding(8)
        }
        Divider()
        ImageMarkupToolbar(markup: markup)
      }
      .disabled(markup.isExporting)
    }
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
