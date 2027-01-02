import Foundation

public enum DiagnosticsWords {
  public static let nothingKnown = "other"

  public static func known(in text: String) -> String {
    let low = text.lowercased()
    var found = systemErrors.filter { hasWord($0, in: text) }
    found += providerErrors.filter { hasWord($0, in: low) }
    found += phrases.filter { low.contains($0) }
    if let status = number(after: httpStatus, in: text) { found.append("HTTP \(status)") }
    if let code = number(after: exitCode, in: text) { found.append("exit \(code)") }
    return found.isEmpty ? nothingKnown : found.prefix(maxWords).joined(separator: ", ")
  }

  public static func knownExceptionType(_ type: String) -> String {
    exceptionTypes.contains(type) ? type : "Exception"
  }

  static func knownErrorDomain(_ domain: String) -> String {
    errorDomains.contains(domain) ? domain : "NSError"
  }

  private static let maxWords = 8
  private static let systemErrors = [
    "EACCES", "EADDRINUSE", "EAGAIN", "EBADF", "EBUSY", "ECONNABORTED", "ECONNREFUSED", "ECONNRESET",
    "EEXIST", "EHOSTUNREACH", "EINVAL", "EIO", "EMFILE", "ENETUNREACH", "ENOENT", "ENOMEM", "ENOSPC",
    "ENOTFOUND", "EPERM", "EPIPE", "EROFS", "ETIMEDOUT",
  ]
  private static let providerErrors = [
    "api_error", "authentication_error", "billing_error", "context_length_exceeded", "insufficient_quota",
    "internal_error", "internal_server_error", "invalid_request_error", "model_not_found", "not_found_error",
    "overloaded_error", "permission_error", "rate_limit_error", "rate_limit_exceeded", "request_too_large",
    "server_error", "stream_error", "timeout_error",
  ]
  private static let phrases = [
    "bad gateway", "bad request", "broken pipe", "connection closed", "connection refused",
    "connection reset", "context window", "database is locked", "disk is full", "disk image is malformed",
    "fetch failed", "gateway timeout", "internal server error", "invalid json", "new version crashed",
    "new version damaged_data", "new version reported", "new version silent", "no space left",
    "no such file", "not a directory", "not found", "out of memory", "overloaded", "permission denied",
    "process exited", "protocol", "rate limit", "read-only", "service unavailable", "socket hang up",
    "stream disconnected", "stream error", "timed out", "too many open files", "unexpected end",
  ]
  private static let exceptionTypes = [
    "EXC_ARITHMETIC", "EXC_BAD_ACCESS", "EXC_BAD_INSTRUCTION", "EXC_BREAKPOINT", "EXC_CRASH", "EXC_GUARD",
    "EXC_RESOURCE", "EXC_SOFTWARE", "EXC_SYSCALL", "SIGABRT", "SIGBUS", "SIGFPE", "SIGILL", "SIGPIPE",
    "SIGSEGV", "SIGSYS", "SIGTRAP", "NSGenericException", "NSInternalInconsistencyException",
    "NSInvalidArgumentException", "NSRangeException", "NSObjectInaccessibleException",
    "NSUnknownKeyException", "C++ Exception", "Fatal Error",
  ]
  private static let errorDomains = [
    "NSCocoaErrorDomain", "NSMachErrorDomain", "NSOSStatusErrorDomain", "NSPOSIXErrorDomain",
    "NSURLErrorDomain", "NSXPCConnectionErrorDomain", "kCFErrorDomainCFNetwork",
  ]
  private static let httpStatus = expression(
    #"\b(?:http|status|status code|api error|error|code)[ :=(]{1,3}([45]\d\d)\b"#)
  private static let exitCode = expression(#"\bexit(?:ed with)?(?: code| status)?[ :=]{1,3}(\d{1,3})\b"#)

  private static func expression(_ pattern: String) -> NSRegularExpression {
    try! NSRegularExpression(pattern: pattern, options: .caseInsensitive)
  }

  private static func number(after expression: NSRegularExpression, in text: String) -> String? {
    let whole = NSRange(text.startIndex..., in: text)
    return expression.firstMatch(in: text, range: whole)
      .flatMap { Range($0.range(at: 1), in: text) }
      .map { String(text[$0]) }
  }

  private static func hasWord(_ word: String, in text: String) -> Bool {
    text.range(of: #"\b\#(word)\b"#, options: .regularExpression) != nil
  }
}
