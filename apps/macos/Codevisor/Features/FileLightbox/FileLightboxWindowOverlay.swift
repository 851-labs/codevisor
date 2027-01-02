import AppKit
import CodevisorCore
import CodevisorUI
import SwiftUI

struct FileLightboxWindowOverlay: View {
  let lightbox: FileLightbox
  let environment: AppEnvironment

  var body: some View {
    FileLightboxWindowAnchor(isPresented: lightbox.isPresented, lightbox: lightbox, environment: environment)
      .frame(width: 0, height: 0)
      .accessibilityHidden(true)
  }
}

private struct FileLightboxWindowAnchor: NSViewRepresentable {
  let isPresented: Bool
  let lightbox: FileLightbox
  let environment: AppEnvironment

  func makeCoordinator() -> WindowOverlayPresenter { WindowOverlayPresenter() }

  func makeNSView(context: Context) -> NSView { NSView() }

  func updateNSView(_ view: NSView, context: Context) {
    guard isPresented else { return context.coordinator.remove() }

    context.coordinator.present(in: view.window) {
      FileLightboxOverlayView(lightbox: lightbox, environment: environment)
    }
  }

  static func dismantleNSView(_ view: NSView, coordinator: WindowOverlayPresenter) {
    coordinator.remove()
  }
}

final class FileLightboxOverlayView: WindowOverlayView {
  private let lightbox: FileLightbox

  private enum Key {
    static let escape: UInt16 = 53
    static let leftArrow: UInt16 = 123
    static let rightArrow: UInt16 = 124
  }

  init(lightbox: FileLightbox, environment: AppEnvironment) {
    self.lightbox = lightbox
    super.init(content: FileLightboxPanel(lightbox: lightbox).themedRoot().environment(environment))
  }

  override func consume(_ event: NSEvent) -> Bool {
    if lightbox.isMarkingUp, consumeMarkupCommand(event) { return true }
    if event.keyCode == Key.escape || Self.isCloseCommand(event) {
      lightbox.dismiss()
      return true
    }
    if holdsFocus || isCommand(event) { return false }

    page(for: event)
    return true
  }

  private func consumeMarkupCommand(_ event: NSEvent) -> Bool {
    if event.keyCode == Key.escape {
      lightbox.cancelMarkup()
      return true
    }
    guard event.charactersIgnoringModifiers?.lowercased() == "z" else { return false }
    switch event.modifierFlags.intersection(.deviceIndependentFlagsMask) {
    case .command: lightbox.undoMarkup()
    case [.command, .shift]: lightbox.redoMarkup()
    default: return false
    }
    return true
  }

  private func page(for event: NSEvent) {
    switch event.keyCode {
    case Key.leftArrow: lightbox.showPrevious()
    case Key.rightArrow: lightbox.showNext()
    default: break
    }
  }

  private func isCommand(_ event: NSEvent) -> Bool {
    event.modifierFlags.contains(.command)
  }
}
