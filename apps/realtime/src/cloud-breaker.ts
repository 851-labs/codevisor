export const BREAKER_OPEN_MS = 10_000
export const BREAKER_PROBE_MS = 1_000

export class CloudBreaker {
  #openUntil = 0
  #lastProbe = 0

  constructor(
    private readonly openMs = BREAKER_OPEN_MS,
    private readonly probeMs = BREAKER_PROBE_MS
  ) {}

  admits(now: number): boolean {
    if (now >= this.#openUntil) return true
    if (now - this.#lastProbe < this.probeMs) return false
    this.#lastProbe = now
    return true
  }

  failed(now: number): void {
    this.#openUntil = now + this.openMs
    this.#lastProbe = now
  }

  succeeded(): void {
    this.#openUntil = 0
  }
}
