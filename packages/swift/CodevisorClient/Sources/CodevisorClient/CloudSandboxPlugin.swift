import Foundation

public struct CloudSandboxPlugin: Equatable, Identifiable, Sendable {
  public struct Account: Decodable, Identifiable, Sendable {
    public let id: String
    public let plugin: String
    public let label: String
  }

  public let id: String
  public let name: String
  public let accounts: ServerPluginAccountSpec

  struct Catalog: Decodable {
    let servers: [Entry]

    struct Entry: Decodable {
      let server: Server

      var plugin: CloudSandboxPlugin? {
        guard server.name.hasPrefix("dev.codevisor/"), let name = server.title,
          let details = server.metadata?.details, details.bundled != nil, let accounts = details.accounts,
          accounts.oauth != nil || !accounts.fields.isEmpty,
          accounts.fields.allSatisfy({ $0.type == .secret || $0.type == .email })
        else { return nil }
        return CloudSandboxPlugin(id: server.name, name: name, accounts: accounts)
      }
    }

    struct Server: Decodable {
      let name: String
      let title: String?
      let metadata: Metadata?

      enum CodingKeys: String, CodingKey {
        case name, title
        case metadata = "_meta"
      }
    }

    struct Metadata: Decodable {
      let details: Details?

      enum CodingKeys: String, CodingKey {
        case details = "dev.codevisor/plugin"
      }
    }

    struct Details: Decodable {
      let bundled: String?
      let accounts: ServerPluginAccountSpec?
    }
  }
}
