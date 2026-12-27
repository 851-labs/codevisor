import Testing
@testable import CodevisorUI

struct SidebarItemAvailabilityTests {
  @Test func aListedItemOnAKnownMachineIsAvailableEvenWhenOffline() {
    #expect(SidebarItemAvailability(.listed, on: .reachable) == .available)
    #expect(SidebarItemAvailability(.listed, on: .connecting) == .available)
    #expect(SidebarItemAvailability(.listed, on: .unreachable) == .available)
  }

  @Test func archivedItemsAreGone() {
    #expect(SidebarItemAvailability(.hidden, on: .reachable) == .gone)
    #expect(SidebarItemAvailability(.hidden, on: .connecting) == .gone)
    #expect(SidebarItemAvailability(.hidden, on: .unreachable) == .gone)
  }

  @Test func itemsOnAnUnknownMachineAreGoneEvenWhenCached() {
    #expect(SidebarItemAvailability(.listed, on: .unknown) == .gone)
  }

  @Test func aMissingItemWaitsOnlyWhileItsMachineIsSyncing() {
    #expect(SidebarItemAvailability(.missing, on: .connecting) == .pending)
    #expect(SidebarItemAvailability(.missing, on: .reachable) == .gone)
    #expect(SidebarItemAvailability(.missing, on: .unreachable) == .gone)
  }
}
