import Foundation

public func markdownSandboxOutputPath(_ target: String) -> String? {
  guard target.hasPrefix("sandbox:/mnt/data/"),
    let path = target.dropFirst("sandbox:".count).removingPercentEncoding,
    path.rangeOfCharacter(from: .controlCharacters) == nil,
    !path.contains("\\"), !path.contains("//"), !path.hasSuffix("/"),
    !path.split(separator: "/").contains(where: { $0.hasPrefix(".") })
  else { return nil }
  return path
}
