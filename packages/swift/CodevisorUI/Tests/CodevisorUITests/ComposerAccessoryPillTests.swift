#if canImport(AppKit)
  import AppKit
  import CodevisorCore
  import SwiftUI
  import Testing
  @testable import CodevisorUI

  @Suite("Controls above the composer")
  @MainActor
  struct ComposerAccessoryPillTests {
    enum Control: CaseIterable {
      case agents
      case reconnecting
      case scrollToBottom
    }

    @Test(
      "A control keeps its outline in a window that is not in front",
      arguments: Control.allCases, [NSAppearance.Name.aqua, .darkAqua])
    func outlineInBackgroundWindow(control: Control, appearance: NSAppearance.Name) throws {
      let picture = try drawWithoutGlass(view(for: control), appearance: appearance)

      let edge = try #require(picture.colorAt(x: picture.pixelsWide / 2, y: 0))
      let corner = try #require(picture.colorAt(x: 0, y: 0))

      #expect(edge.alphaComponent > 0.08)
      #expect(corner.alphaComponent < 0.01)
    }

    private func view(for control: Control) -> AnyView {
      switch control {
      case .agents:
        AnyView(ComposerAccessoryPill(Text("9 Agents"), id: .childAgents, in: nil, action: {}) { Circle() })
      case .reconnecting:
        AnyView(TranscriptReconnectIndicator())
      case .scrollToBottom:
        AnyView(ScrollToBottomControl())
      }
    }

    private func drawWithoutGlass(_ view: AnyView, appearance: NSAppearance.Name) throws -> NSBitmapImageRep {
      let host = NSHostingView(rootView: view)
      host.frame = CGRect(origin: .zero, size: host.fittingSize)
      let window = NSWindow(
        contentRect: host.frame, styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearance = NSAppearance(named: appearance)
      window.backgroundColor = .clear
      window.isOpaque = false
      defer {
        window.contentView = nil
        window.close()
      }
      window.contentView = host
      host.layoutSubtreeIfNeeded()
      let picture = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
      host.cacheDisplay(in: host.bounds, to: picture)
      return picture
    }
  }

  private struct ScrollToBottomControl: View {
    @Namespace private var glass

    var body: some View {
      TranscriptScrollControls(
        earlierHistoryCollapse: nil, disclosure: TranscriptDisclosureStore(), showsScrollToBottom: true,
        glassNamespace: glass, scrollToBottom: {})
    }
  }
#endif
