struct PageRequest<Tab: Hashable & Sendable>: Equatable, Sendable {
  let tab: Tab
  let isAnimated: Bool
  let number: Int
}
