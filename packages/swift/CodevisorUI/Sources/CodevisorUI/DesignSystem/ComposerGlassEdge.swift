import SwiftUI

struct ComposerGlassEdge<S: Shape>: View {
  let shape: S
  @Environment(\.appearsActive) private var appearsActive

  var body: some View {
    if losesGlassEdge {
      shape.stroke(Color.separatorColor, lineWidth: 2).clipShape(shape)
    }
  }

  private var losesGlassEdge: Bool {
    #if os(macOS)
      !appearsActive
    #else
      false
    #endif
  }
}
