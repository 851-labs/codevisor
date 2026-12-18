import CodevisorClient
import Foundation
import ScreenSharingV2

public struct ScreenSharingMachine {
  public typealias MakeVNCTransport =
    @MainActor (_ displayId: String, _ options: ScreenSharingVNCTransport.Options) -> any ScreenSharingTransport

  public let id: String
  public var channel: @MainActor () -> any ScreenSharingHostChannel
  public var connector: ScreenSharingV2Connector
  public var appName: String
  public var signer: ScreenSharingStartSigner
  public var installId: UUID
  public var presentsTiles: Bool
  public var makeVNCTransport: MakeVNCTransport?
  public var target: String?
  public var isReady: @MainActor () -> Bool = { false }
  public var userAsked: @MainActor () -> Void = {}
  public var heartbeatInterval = ScreenSharingConnectionDeadlines.heartbeatInterval

  public init(
    id: String, channel: @escaping @MainActor () -> any ScreenSharingHostChannel, connector: ScreenSharingV2Connector,
    appName: String, signer: ScreenSharingStartSigner, installId: UUID, presentsTiles: Bool = false,
    makeVNCTransport: MakeVNCTransport? = nil
  ) {
    self.id = id
    self.channel = channel
    self.connector = connector
    self.appName = appName
    self.signer = signer
    self.installId = installId
    self.presentsTiles = presentsTiles
    self.makeVNCTransport = makeVNCTransport
  }
}
