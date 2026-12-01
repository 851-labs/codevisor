import Foundation

public enum PluginAccountGuidePrimaryAction: Equatable {
  case signInToCloud
  case openLink(title: String, url: URL)
  case next
  case connect
}
