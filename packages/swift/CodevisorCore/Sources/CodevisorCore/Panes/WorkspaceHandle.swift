import Foundation

enum WorkspaceHandle {
  static func preferred(for id: UUID) -> String {
    let suffix = withUnsafeBytes(of: id.uuid) { $0.suffix(4).reduce(0) { ($0 << 8) | Int($1) } }
    return names[suffix % names.count]
  }

  private static let names =
    words(PackageResources.worktree_names_ingredients_json) + words(PackageResources.worktree_names_dishes_json)

  private static func words(_ bytes: [UInt8]) -> [String] {
    guard let names = try? JSONDecoder().decode([String].self, from: Data(bytes)), !names.isEmpty else {
      preconditionFailure("Missing workspace handle names")
    }
    return names
  }
}
