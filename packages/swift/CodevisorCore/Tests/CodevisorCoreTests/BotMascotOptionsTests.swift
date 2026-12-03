import Foundation
import Testing

@testable import CodevisorCore

@Suite("Bot mascot options")
struct BotMascotOptionsTests {
  struct WearRow: CustomTestStringConvertible, Sendable {
    let name: String
    let item: BotMascotOptions.Choice
    let hatColor: String
    var testDescription: String { name }
  }

  struct FallbackRow: CustomTestStringConvertible, Sendable {
    let name: String
    let saved: ServerBotMascot
    let drawn: ServerBotMascot
    var testDescription: String { name }
  }

  static let fabric = ["red", "blue"].map { BotMascotOptions.Swatch(id: $0, title: $0, hex: "#000000") }
  static let beanie = ServerBotMascot(color: "mint", hat: "beanie", hatColor: "red", eyewear: "none")

  static let wearRows = [
    WearRow(
      name: "keeps a color the next hat offers",
      item: .init(id: "party", title: "Party hat", hasAuto: true, swatches: fabric), hatColor: "red"),
    WearRow(name: "resets a color the next hat lacks", item: .init(id: "crown", title: "Crown"), hatColor: "auto"),
  ]

  static let fallbackRows = [
    FallbackRow(name: "keeps a look it knows", saved: beanie, drawn: beanie),
    FallbackRow(
      name: "draws an unknown color as the default",
      saved: ServerBotMascot(color: "ultraviolet", hat: "none", eyewear: "none"),
      drawn: ServerBotMascot(color: "sunny", hat: "none", eyewear: "none")),
    FallbackRow(
      name: "takes off an unknown hat and eyewear",
      saved: ServerBotMascot(color: "mint", hat: "jetpack", hatColor: "red", eyewear: "visor", eyewearColor: "red"),
      drawn: ServerBotMascot(color: "mint", hat: "none", eyewear: "none")),
    FallbackRow(
      name: "draws an unknown item color as Auto",
      saved: ServerBotMascot(color: "mint", hat: "beanie", hatColor: "plaid", eyewear: "none"),
      drawn: ServerBotMascot(color: "mint", hat: "beanie", eyewear: "none")),
    FallbackRow(
      name: "draws a color the item doesn't offer as Auto",
      saved: ServerBotMascot(color: "mint", hat: "crown", hatColor: "red", eyewear: "none"),
      drawn: ServerBotMascot(color: "mint", hat: "crown", eyewear: "none")),
  ]

  @Test("Switching hats", arguments: wearRows)
  func wearing(row: WearRow) {
    let worn = row.item.worn(over: Self.beanie, on: .hat)

    #expect(worn.hat == row.item.id)
    #expect(worn.hatColor == row.hatColor)
  }

  @Test("Shows the first swatch for Auto on an item without an Auto color")
  func shownSwatch() {
    let wizard = BotMascotOptions.Choice(id: "wizard", title: "Wizard hat", swatches: Self.fabric)
    let party = BotMascotOptions.Choice(id: "party", title: "Party hat", hasAuto: true, swatches: Self.fabric)

    #expect(wizard.shownSwatch(for: "auto") == "red")
    #expect(party.shownSwatch(for: "auto") == "auto")
    #expect(wizard.shownSwatch(for: "blue") == "blue")
  }

  @Test("Draws the parts of a look this app knows and the fallback for the rest", arguments: fallbackRows)
  func drawable(row: FallbackRow) {
    #expect(BotMascotOptions.bundled.drawable(row.saved) == row.drawn)
  }
}
