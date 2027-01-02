import Foundation

extension UnsafeMutableRawBufferPointer {
  func hand(_ data: Data) -> UInt64 {
    if count == data.count { data.copyBytes(to: self) }
    return UInt64(data.count)
  }
}
