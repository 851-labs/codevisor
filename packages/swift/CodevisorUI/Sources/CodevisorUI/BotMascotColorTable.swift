import CodevisorClient
import CodevisorCore
import Foundation

struct BotMascotColorTable: Sendable {
  static let none = BotMascotOptions.noItem

  private typealias ColorsByBody = [String: [String]]
  private typealias ColorsByChoice = [String: ColorsByBody]

  private let categories: [String: [String: ColorsByChoice]]

  init(json data: Data) throws {
    categories = try JSONDecoder().decode([String: [String: ColorsByChoice]].self, from: data)
  }

  func colors(of item: String, in category: String, choice: String, body: String) -> [String] {
    guard let byChoice = categories[category]?[item] else { return [] }
    return (byChoice[choice] ?? byChoice[ServerBotMascot.autoColor])?[body] ?? []
  }
}
