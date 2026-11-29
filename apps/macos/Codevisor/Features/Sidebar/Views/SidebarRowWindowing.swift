import CodevisorUI

struct SidebarRowWindowing<Row, ID: Hashable> {
  var kind: (Row) -> Int = { _ in 0 }
  var keptIDs: () -> Set<ID> = { [] }
  var onPlan: (SidebarRowWindow<ID>) -> Void = { _ in }
}
