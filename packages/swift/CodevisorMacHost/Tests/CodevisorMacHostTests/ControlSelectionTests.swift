import Foundation
import Testing

@testable import CodevisorMacHost

struct ControlSelectionTests {
  private func selection(_ input: String, _ value: String) throws -> NSRange {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return try decoder.decode(ControlSelection.self, from: Data(input.utf8)).range(in: value)
  }

  @Test func findsOnlyTheOccurrenceWithBothNeighbors() throws {
    let value = "🟠 red / red / blue"
    #expect(throws: MacHostFailure.self) { try selection(#"{"text":"red"}"#, value) }
    let input = #"{"text":"red","prefix":"/ ","suffix":" /","selection_type":"cursor_after"}"#
    #expect(try selection(input, value) == NSRange(location: 12, length: 0))
    #expect(try selection(#"{"all":true}"#, value).length == value.utf16.count)
  }

  @Test func protectsBothEndsAndInsertionPointsInsideCharacters() throws {
    let value = "a🔵e\u{301}"
    for (start, length) in [(1, 1), (2, 0), (3, 1), (4, 0)] {
      let input = #"{"start":\#(start),"length":\#(length)}"#
      #expect(throws: MacHostFailure.self) { try selection(input, value) }
    }
    #expect(try selection(#"{"start":3,"length":2}"#, value) == NSRange(location: 3, length: 2))
    #expect(try selection(#"{"start":5,"length":0}"#, value) == NSRange(location: 5, length: 0))
  }

  @Test func checksOffsetsBeforeAddingLengths() throws {
    let value = "🔵 Blue"
    #expect(throws: MacHostFailure.self) { try selection(#"{"start":1,"length":1}"#, value) }
    #expect(throws: MacHostFailure.self) { try selection(#"{"start":1,"length":9223372036854775807}"#, value) }
    #expect(try selection(#"{"start":0,"length":2}"#, value) == NSRange(location: 0, length: 2))
  }
}
