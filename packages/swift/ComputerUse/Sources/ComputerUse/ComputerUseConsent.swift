struct ComputerUseConsent: Sendable {
  @TaskLocal static var current: ComputerUseConsent?

  let renew: @Sendable () throws -> Void
}
