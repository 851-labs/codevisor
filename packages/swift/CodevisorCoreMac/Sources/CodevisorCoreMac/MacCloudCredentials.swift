import CodevisorCore
import Foundation
import Security

enum MacCloudCredentials {
  static func live() -> any CloudCredentialStore {
    #if DEBUG
      return store(
        cloud: CodevisorAppVariant.developmentCloud?.url,
        hasSigningTeam: hasSigningTeam,
        clientData: CodevisorAppVariant.applicationSupportURL()
      )
    #else
      return KeychainCloudCredentialStore.shared
    #endif
  }

  #if DEBUG
    static func store(cloud: URL?, hasSigningTeam: Bool, clientData: URL) -> any CloudCredentialStore {
      guard !hasSigningTeam, cloud?.scheme == "http", cloud?.host == "localhost", cloud?.port != nil else {
        return KeychainCloudCredentialStore.shared
      }
      return DevelopmentCloudCredentialStore(clientData: clientData)
    }

    private static var hasSigningTeam: Bool {
      var code: SecStaticCode?
      var info: CFDictionary?
      let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
      guard SecStaticCodeCreateWithPath(Bundle.main.bundleURL as CFURL, [], &code) == errSecSuccess,
        let code,
        SecCodeCopySigningInformation(code, flags, &info) == errSecSuccess,
        let info = info as? [String: Any]
      else { return true }
      return info[kSecCodeInfoTeamIdentifier as String] != nil
    }
  #endif
}
