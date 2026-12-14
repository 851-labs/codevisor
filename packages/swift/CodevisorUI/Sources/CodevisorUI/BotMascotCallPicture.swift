import CodevisorClient
import Foundation

@MainActor
public enum BotMascotCallPicture {
  public static func data(of mascot: ServerBotMascot, byteLimit: Int) async -> Data? {
    let still = BotMascotStill(mascot, framing: .figure, pose: .calling)
    await BotMascotStills.shared.load(still)
    guard let image = BotMascotStills.shared.image(for: still) else { return nil }

    return await BotMascotCompactImage.data(of: image, byteLimit: byteLimit)
  }
}
