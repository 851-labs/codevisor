import CodevisorClient
import Foundation

public struct DiagnosticSite: Sendable, Equatable {
  public let file: String
  public let function: String

  public init(file: StaticString = #fileID, function: StaticString = #function) {
    self.file = "\(file)"
    self.function = "\(function)"
  }
}

public struct ReportedError: Sendable, Equatable {
  public static let unnamedIssue = "reported_error"

  public let site: DiagnosticSite
  public let words: String
  public let issue: String
  public let component: String
  public let errorType: String?
  let shouldReport: Bool

  public init(
    site: DiagnosticSite,
    detail: String?,
    issue: DiagnosticIssueName? = nil,
    component: String = "app",
    error: (any Error)? = nil
  ) {
    self.site = site
    words = DiagnosticsWords.known(in: detail ?? "")
    self.issue = issue?.rawValue ?? Self.unnamedIssue
    self.component = issue?.component ?? component
    errorType = error.map(Self.describeType)
    shouldReport = issue != nil || !Self.expected(error)
  }

  private static func expected(_ error: (any Error)?) -> Bool {
    guard let error else { return false }
    if isTaskCancellation(error) || CodevisorServerClientError.isRefusal(error) { return true }
    if let transport = error as? any ServerTransportFailure { return transport.isConnectionLoss }
    if let url = error as? URLError {
      return [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost, .dnsLookupFailed]
        .contains(url.code)
    }
    return serverErrorCode(error) == "accountSyncOffline"
  }

  private static func describeType(_ error: any Error) -> String {
    guard type(of: error) is NSError.Type else { return String(reflecting: type(of: error)) }
    let nsError = error as NSError
    return "\(DiagnosticsWords.knownErrorDomain(nsError.domain)) \(nsError.code)"
  }
}
