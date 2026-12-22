struct FileByteRange: Equatable {
  let start: Int
  private let end: Int?

  static let chunkSize = 4 * 1024 * 1024

  init?(header: String?) {
    guard let match = header?.wholeMatch(of: /bytes=(\d+)-(\d*)/), let start = Int(match.1) else { return nil }

    self.start = start
    end = Int(match.2)
    if let end, end < start { return nil }
  }

  var firstChunk: ClosedRange<Int> { chunk(from: start, through: end ?? .max) }

  func last(inFileOf size: Int) -> Int { min(end ?? .max, size - 1) }

  func chunk(from offset: Int, through last: Int) -> ClosedRange<Int> {
    let (chunkEnd, overflows) = offset.addingReportingOverflow(Self.chunkSize - 1)
    return offset...(overflows ? last : min(last, chunkEnd))
  }
}
