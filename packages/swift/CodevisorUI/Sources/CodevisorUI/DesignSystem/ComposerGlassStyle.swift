import SwiftUI

public enum ComposerGlassStyle {
  public static let clusterSpacing: CGFloat = 8
}

public enum ComposerGlassElement: String, Hashable {
  case composer
  case childAgents
  case reconnecting
  case todos
  case goal
  case queue
  case commandPalette
  case scrollToBottom
  case collapseSteps
  case newChatConfiguration
}

extension View {
  public func composerGlassSurface(
    cornerRadius: CGFloat,
    id: ComposerGlassElement? = nil,
    in namespace: Namespace.ID? = nil,
    transition: GlassEffectTransition = .matchedGeometry
  ) -> some View {
    composerGlassSurface(
      shape: RoundedRectangle(cornerRadius: cornerRadius),
      id: id,
      in: namespace,
      transition: transition
    )
  }

  public func composerGlassSurface<S: Shape>(
    shape: S,
    id: ComposerGlassElement? = nil,
    in namespace: Namespace.ID? = nil,
    transition: GlassEffectTransition = .matchedGeometry,
    interactive: Bool = false
  ) -> some View {
    modifier(
      ComposerGlassSurfaceModifier(
        shape: shape,
        id: id,
        namespace: namespace,
        transition: transition,
        interactive: interactive
      )
    )
  }
}

private struct ComposerGlassSurfaceModifier<S: Shape>: ViewModifier {
  let shape: S
  let id: ComposerGlassElement?
  let namespace: Namespace.ID?
  let transition: GlassEffectTransition
  let interactive: Bool

  @ViewBuilder
  func body(content: Content) -> some View {
    let surface =
      content
      .background { ComposerGlassEdge(shape: shape) }
      .contentShape(shape)
      .glassEffect(.regular.interactive(interactive), in: shape)
    if let id, let namespace {
      surface
        .glassEffectID(id.rawValue, in: namespace)
        .glassEffectTransition(transition)
    } else {
      surface
    }
  }
}
