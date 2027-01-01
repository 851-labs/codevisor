#if canImport(Darwin)
  import Darwin
#else
  import Glibc
#endif
import Foundation

struct BridgeSocket {
  let fd: Int32
  let path: String
  let token: String
  private let lock: Int32

  static func path(for directory: String) -> String {
    let hash = directory.utf8.reduce(UInt32(2_166_136_261)) { ($0 ^ UInt32($1)) &* 16_777_619 }
    return "/tmp/codevisor-cu-\(getuid())-\(String(hash, radix: 16)).sock"
  }

  init(directory: String) throws {
    guard directory.hasPrefix("/"), !directory.utf8.contains(0) else { throw POSIXError(.EINVAL) }
    let root = URL(fileURLWithPath: directory, isDirectory: true)
    try FileManager.default.createDirectory(
      at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let tokenFile = root.appendingPathComponent("computer-use-token").path
    let file = open(tokenFile, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0o600)
    guard file >= 0 else { throw POSIXError(.EACCES) }
    do {
      var info = stat()
      guard fstat(file, &info) == 0, info.st_uid == getuid(), info.st_nlink == 1,
        info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG), info.st_mode & 0o077 == 0,
        flock(file, LOCK_EX | LOCK_NB) == 0, info.st_size <= 4096
      else { throw POSIXError(.EACCES) }
      if info.st_size == 0 {
        let fresh = UUID().uuidString + UUID().uuidString
        let count = fresh.withCString { write(file, $0, fresh.utf8.count) }
        guard count == fresh.utf8.count else { throw POSIXError(.EIO) }
        token = fresh
      } else {
        var bytes = [UInt8](repeating: 0, count: Int(info.st_size))
        guard read(file, &bytes, bytes.count) == bytes.count else { throw POSIXError(.EIO) }
        token = String(decoding: bytes, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { throw POSIXError(.EINVAL) }
      }
      path = Self.path(for: directory)
      fd = try Self.listenAt(path)
      lock = file
    } catch {
      close(file)
      throw error
    }
  }

  private static func listenAt(_ path: String) throws -> Int32 {
    #if canImport(Darwin)
      let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    #else
      let fd = socket(AF_UNIX, Int32(SOCK_STREAM.rawValue), 0)
    #endif
    guard fd >= 0 else { throw POSIXError(.EIO) }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let length = socklen_t(MemoryLayout<sockaddr_un>.size)
    #if canImport(Darwin)
      address.sun_len = UInt8(length)
    #endif
    withUnsafeMutableBytes(of: &address.sun_path) { bytes in
      path.utf8CString.withUnsafeBytes { bytes.copyBytes(from: $0) }
    }
    let bound = withUnsafePointer(to: &address) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { addr in
        if bind(fd, addr, length) == 0 { return true }
        var info = stat()
        guard errno == EADDRINUSE, lstat(path, &info) == 0, info.st_uid == getuid(),
          info.st_mode & mode_t(S_IFMT) == mode_t(S_IFSOCK), connect(fd, addr, length) != 0, errno == ECONNREFUSED,
          unlink(path) == 0
        else { return false }
        return bind(fd, addr, length) == 0
      }
    }
    guard bound, chmod(path, 0o600) == 0, configure(fd), listen(fd, 16) == 0 else {
      close(fd)
      if bound { unlink(path) }
      throw POSIXError(.EADDRINUSE)
    }
    return fd
  }

  static func configure(_ fd: Int32) -> Bool {
    fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 && fcntl(fd, F_SETFL, O_NONBLOCK) == 0
  }

  func remove() {
    unlink(path)
    close(lock)
  }
}
