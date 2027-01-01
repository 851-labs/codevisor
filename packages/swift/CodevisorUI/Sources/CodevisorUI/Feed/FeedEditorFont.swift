import SwiftUI

enum FeedEditorFont {
  #if os(macOS)
    private static let size: CGFloat = 20
    static let swiftUI = Font.system(size: size)
    static var native: NSFont { .systemFont(ofSize: size) }
    static var lineHeight: CGFloat { NSLayoutManager().defaultLineHeight(for: native) }
  #else
    static let swiftUI = Font.title3
    static var native: UIFont { .preferredFont(forTextStyle: .title3) }
    static var lineHeight: CGFloat { native.lineHeight }
  #endif
}
