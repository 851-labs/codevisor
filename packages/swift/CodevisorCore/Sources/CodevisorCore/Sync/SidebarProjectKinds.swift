import Foundation

struct SidebarProjectKinds: Equatable {
  let bots: Set<UUID>
  let scratch: Set<UUID>

  init(_ projects: [Project] = []) {
    bots = Set(projects.filter(\.isBot).map(\.id))
    scratch = Set(projects.filter(\.isScratch).map(\.id))
  }
}
