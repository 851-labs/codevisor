import CryptoKit
import Foundation

public struct SealedPackage: Codable, Equatable, Sendable {
  public struct Recipient: Codable, Equatable, Sendable {
    public var deviceId: String
    public var ephemeralPublicKey: String
    public var key: String
    public var sender: String?
  }

  public struct Device: Equatable, Sendable {
    public var deviceId: String
    public var publicKey: String

    public init(deviceId: String, publicKey: String) {
      self.deviceId = deviceId
      self.publicKey = publicKey
    }
  }

  public var version: Int
  public var sender: String
  public var recipients: [Recipient]
  public var nonce: String
  public var body: String

  private static let bodyAAD = Data("codevisor-sealed-package-v1".utf8)
  private static let keyChannel = "codevisor-sealed-package-key"

  public static func parse(_ text: String) throws -> SealedPackage {
    let package = try JSONDecoder().decode(SealedPackage.self, from: Data(text.utf8))
    guard package.version == 1 else { throw SealedPackageError.newerFormat }
    return package
  }

  public func isSealed(for deviceId: String) -> Bool {
    recipients.contains { $0.deviceId == deviceId }
  }

  public func open(secretKey: Data, deviceId: String) throws -> Data {
    try openBody(dataKey: dataKey(secretKey: secretKey, deviceId: deviceId))
  }

  public func reshare(secretKey: Data, deviceId: String, with devices: [Device]) throws -> [Recipient] {
    let dataKey = try dataKey(secretKey: secretKey, deviceId: deviceId)
    _ = try openBody(dataKey: dataKey)
    let wrapper = try CloudChannelCrypto.publicKey(forSecretKey: secretKey)
    return try devices.filter { !isSealed(for: $0.deviceId) }.map { device in
      let channel = try CloudChannelCrypto.openChannel(
        openerSecretKey: secretKey, responderPublicKey: device.publicKey)
      let wrapped = try channel.cipher.seal(
        dataKey, channelId: "\(Self.keyChannel)|\(device.deviceId)", direction: .openerToResponder, seq: 0)
      return Recipient(
        deviceId: device.deviceId,
        ephemeralPublicKey: channel.ephemeralPublicKey,
        key: CloudChannelCrypto.base64URLEncode(wrapped),
        sender: wrapper
      )
    }
  }

  private func dataKey(secretKey: Data, deviceId: String) throws -> Data {
    guard let mine = recipients.first(where: { $0.deviceId == deviceId }) else {
      throw SealedPackageError.notForThisDevice
    }
    guard let wrapped = CloudChannelCrypto.base64URLDecode(mine.key) else {
      throw SealedPackageError.malformed
    }
    let cipher = try CloudChannelCrypto.acceptChannel(
      responderSecretKey: secretKey,
      openerPublicKey: mine.sender ?? sender,
      ephemeralPublicKey: mine.ephemeralPublicKey
    )
    return try cipher.open(
      wrapped, channelId: "\(Self.keyChannel)|\(deviceId)", direction: .openerToResponder, seq: 0)
  }

  private func openBody(dataKey: Data) throws -> Data {
    guard let nonceData = CloudChannelCrypto.base64URLDecode(nonce),
      let box = CloudChannelCrypto.base64URLDecode(body), box.count >= 16
    else { throw SealedPackageError.malformed }
    let sealed = try ChaChaPoly.SealedBox(
      nonce: try ChaChaPoly.Nonce(data: nonceData), ciphertext: box.dropLast(16), tag: box.suffix(16))
    return try ChaChaPoly.open(sealed, using: SymmetricKey(data: dataKey), authenticating: Self.bodyAAD)
  }
}

public enum SealedPackageError: Error, Equatable, LocalizedError {
  case newerFormat
  case notForThisDevice
  case malformed

  public var errorDescription: String? {
    switch self {
    case .newerFormat: "These saved chats are from a newer Codevisor."
    case .notForThisDevice: "These saved chats weren't sealed for this device."
    case .malformed: "These saved chats are damaged."
    }
  }
}
