import Foundation

public struct ServerFilePart: Equatable, Sendable {
  public let offset: Int
  public let fileSize: Int

  private static let partialContentStatus = 206

  public init(offset: Int, fileSize: Int) {
    self.offset = offset
    self.fileSize = fileSize
  }

  init?(_ response: HTTPURLResponse) {
    guard response.statusCode == Self.partialContentStatus,
      let range = response.value(forHTTPHeaderField: "Content-Range"),
      let match = range.wholeMatch(of: /bytes (\d+)-\d+\/(\d+)/),
      let offset = Int(match.1), let fileSize = Int(match.2)
    else { return nil }

    self.init(offset: offset, fileSize: fileSize)
  }
}
