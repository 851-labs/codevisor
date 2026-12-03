import Foundation
import Testing

@testable import CodevisorClient

@Suite("Bot mascot")
struct ServerBotMascotTests {
  @Test("Reads a mascot from a server without item colors as Auto")
  func decodesOlderServer() throws {
    let json = Data(#"{"color":"mint","hat":"beanie","eyewear":"specs"}"#.utf8)

    let mascot = try JSONDecoder().decode(ServerBotMascot.self, from: json)

    #expect(mascot == ServerBotMascot(color: "mint", hat: "beanie", hatColor: "auto", eyewear: "specs"))
  }
}
