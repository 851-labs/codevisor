import Foundation
import Testing
@testable import CodevisorCloud

@Suite("Saved chats sealed by a sandbox")
struct SealedPackageTests {
  private let sealed = [
    "{\"version\":1,\"sender\":\"tNIwwkP_vUVeniz-sCd0iPizoD8J3I-3RWVSQSIZEhY\",\"recipients\":[",
    "{\"deviceId\":\"phone\",\"ephemeralPublicKey\":\"ksv6TPlMtFn-GJtTbB-mq0f3l7ZQI3H9HX_TNk-7r",
    "w4\",\"key\":\"F_h8YAk7EsXqQe7RkgmYyM4P6uyUv8Rt5PHPZEfOPMQRBRG_LP9u9sgTpRTJ_Q9F\"}],\"nonc",
    "e\":\"kIpMy_WpkzXH5Y6p\",\"body\":\"HZ75WlVIqFmDLzbbyFKeTxlc3_J14hAUiVm3jpu7Z6c\"}",
  ].joined()
  private let phoneSecret = "ESslYoY1yye14q2SNGUJcg8KdWQ6Mq-gUB0y3ztzlus"
  private let macSecret = "vebEtEs7unzDGafjMXLSdSUDzORiGA87Fc92kwv8VWI"
  private let macPublic = "vsOzqqZdHyvYkGu7pU7nlG-WYUgnfQaCvVmW_-uMGk8"

  private func key(_ text: String) -> Data { CloudChannelCrypto.base64URLDecode(text)! }

  @Test("A phone opens a package the sandbox sealed for it")
  func phoneOpens() throws {
    let package = try SealedPackage.parse(sealed)
    let opened = try package.open(secretKey: key(phoneSecret), deviceId: "phone")
    #expect(String(data: opened, encoding: .utf8) == "{\"chatFiles\":[]}")
    #expect(throws: SealedPackageError.notForThisDevice) {
      try package.open(secretKey: key(macSecret), deviceId: "mac")
    }
  }

  @Test("A phone shares it with a Mac that joined later, and the Mac can open it")
  func phoneSharesWithMac() throws {
    var package = try SealedPackage.parse(sealed)
    let added = try package.reshare(
      secretKey: key(phoneSecret), deviceId: "phone",
      with: [.init(deviceId: "phone", publicKey: "unused"), .init(deviceId: "mac", publicKey: macPublic)])
    package.recipients += added

    #expect(added.map(\.deviceId) == ["mac"])
    let opened = try package.open(secretKey: key(macSecret), deviceId: "mac")
    #expect(String(data: opened, encoding: .utf8) == "{\"chatFiles\":[]}")
  }
}
