#if os(macOS)
  import AppKit
  import SwiftUI

  public struct SetupSheetFormFitting: ViewModifier {
    private static var groupedFormMargin: CGFloat { 20 }
    private static var sheetChromeHeight: CGFloat { 320 }
    private static var leastRoom: CGFloat { 160 }

    private let maxHeight: CGFloat?

    public init(maxHeight: CGFloat? = nil) {
      self.maxHeight = maxHeight
    }

    public func body(content: Content) -> some View {
      content
        .sheetBackground()
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: room)
        .fixedSize(horizontal: false, vertical: true)
        .mask { Rectangle().padding(.vertical, Self.groupedFormMargin) }
        .padding(-Self.groupedFormMargin)
    }

    private var room: CGFloat {
      let screenRoom = NSScreen.main.map { $0.visibleFrame.height - Self.sheetChromeHeight } ?? .infinity
      return max(Self.leastRoom, min(screenRoom, maxHeight ?? .infinity))
    }
  }

  extension View {
    public func setupSheetFormFitting(maxHeight: CGFloat? = nil) -> some View {
      modifier(SetupSheetFormFitting(maxHeight: maxHeight))
    }
  }
#endif
