import CodevisorClient
import Foundation

public struct BotMascotOptions: Equatable, Sendable {
  public struct Swatch: Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var hex: String

    public init(id: String, title: String, hex: String) {
      self.id = id
      self.title = title
      self.hex = hex
    }
  }

  public struct Choice: Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var hasAuto: Bool
    public var swatches: [Swatch]

    public init(id: String, title: String, hasAuto: Bool = false, swatches: [Swatch] = []) {
      self.id = id
      self.title = title
      self.hasAuto = hasAuto
      self.swatches = swatches
    }

    public func offers(_ color: String) -> Bool {
      color == ServerBotMascot.autoColor || swatches.contains { $0.id == color }
    }

    public func shownSwatch(for color: String) -> String {
      guard color == ServerBotMascot.autoColor, !hasAuto else { return color }
      return swatches.first?.id ?? color
    }

    public func worn(over mascot: ServerBotMascot, on part: ServerBotMascotPart) -> ServerBotMascot {
      var next = mascot
      next[keyPath: part.item] = id
      if !offers(mascot[keyPath: part.color]) { next[keyPath: part.color] = ServerBotMascot.autoColor }
      return next
    }
  }

  public struct ColorChoice: Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var gradient: [String]
    public var accent: String

    public init(id: String, title: String, gradient: [String], accent: String) {
      self.id = id
      self.title = title
      self.gradient = gradient
      self.accent = accent
    }
  }

  public static let noItem = "none"
  private static let nothing = Choice(id: noItem, title: "None")

  public var colors: [ColorChoice]
  public var hats: [Choice]
  public var eyewear: [Choice]
  public var colorRotation: [String]
  public var defaultColor: String

  public init(
    colors: [ColorChoice], hats: [Choice], eyewear: [Choice], colorRotation: [String], defaultColor: String
  ) {
    self.colors = colors
    self.hats = hats
    self.eyewear = eyewear
    self.colorRotation = colorRotation
    self.defaultColor = defaultColor
  }

  public func items(for part: ServerBotMascotPart) -> [Choice] {
    switch part {
    case .hat: hats
    case .eyewear: eyewear
    }
  }

  public func accent(for color: String) -> String? {
    colors.first { $0.id == color }?.accent
  }

  public func nextMascot(afterBotCount count: Int) -> ServerBotMascot {
    let color = colorRotation.isEmpty ? defaultColor : colorRotation[count % colorRotation.count]
    return ServerBotMascot(color: color, hat: Self.noItem, eyewear: Self.noItem)
  }

  public func drawable(_ mascot: ServerBotMascot) -> ServerBotMascot {
    var look = mascot
    look.color = colors.contains { $0.id == mascot.color } ? mascot.color : defaultColor
    for part in [ServerBotMascotPart.hat, .eyewear] {
      look = drawable(look, on: part)
    }
    return look
  }

  private func drawable(_ mascot: ServerBotMascot, on part: ServerBotMascotPart) -> ServerBotMascot {
    let worn = items(for: part).first { $0.id == mascot[keyPath: part.item] } ?? Self.nothing
    return worn.worn(over: mascot, on: part)
  }
}
