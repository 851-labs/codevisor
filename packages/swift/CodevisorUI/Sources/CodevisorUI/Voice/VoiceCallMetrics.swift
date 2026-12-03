import SwiftUI

public struct VoiceCallMetrics {
  public var diameter: CGFloat
  public var endWidth: CGFloat
  public var symbol: Font

  public init(diameter: CGFloat, endWidth: CGFloat, symbol: Font) {
    self.diameter = diameter
    self.endWidth = endWidth
    self.symbol = symbol
  }
}
