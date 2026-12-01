import SwiftUI

enum PluginAccountGuideMetrics {
  #if os(macOS)
    static let rowHorizontalPadding: CGFloat = 12
    static let rowVerticalPadding: CGFloat = 9
    static let currentRowVerticalPadding: CGFloat = 9
    static let titleSpacing: CGFloat = 10
    static let detailSpacing: CGFloat = 10
    static let fieldSpacing: CGFloat = 10
    static let detailFont = Font.callout
    static let noteFont = Font.callout
    static let errorFont = Font.callout
    static let currentTitleFont = Font.body.weight(.semibold)
  #else
    static let rowHorizontalPadding: CGFloat = 16
    static let rowVerticalPadding: CGFloat = 12
    static let currentRowVerticalPadding: CGFloat = 16
    static let titleSpacing: CGFloat = 6
    static let detailSpacing: CGFloat = 8
    static let fieldSpacing: CGFloat = 14
    static let detailFont = Font.subheadline
    static let noteFont = Font.footnote
    static let errorFont = Font.footnote
    static let currentTitleFont = Font.headline
  #endif
}
