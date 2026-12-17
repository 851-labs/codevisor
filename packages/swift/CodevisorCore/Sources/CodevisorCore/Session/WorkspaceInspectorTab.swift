public enum WorkspaceInspectorTab: String, Sendable, Codable, CaseIterable, Identifiable {
  case info, harness, machine, media = "photos", links, files

  public var id: Self { self }

  public static func available(showsHarness: Bool) -> [Self] {
    allCases.filter { $0 != .harness || showsHarness }
  }

  public var title: String {
    switch self {
    case .info: "Info"
    case .harness: "Harness"
    case .machine: "Machine"
    case .media: "Media"
    case .links: "Links"
    case .files: "Files"
    }
  }

  public var systemImage: String {
    switch self {
    case .info: "info.circle"
    case .harness: "sparkle"
    case .machine: "desktopcomputer"
    case .media: "photo.on.rectangle"
    case .links: "link"
    case .files: "folder"
    }
  }
}
