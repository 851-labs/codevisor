export interface BackgroundWork {
  readonly context: ExecutionContextLike
  readonly settled: () => Promise<void>
}

export interface ExecutionContextLike {
  readonly waitUntil: (task: Promise<unknown>) => void
  readonly passThroughOnException: () => void
  readonly props: Record<string, never>
}

export const backgroundWork = (): BackgroundWork => {
  const pending = new Set<Promise<unknown>>()
  const track = (task: Promise<unknown>): void => {
    const settled = task
      .catch((cause: unknown) => console.error("background task failed", cause))
      .finally(() => pending.delete(settled))
    pending.add(settled)
  }
  return {
    context: { waitUntil: track, passThroughOnException: () => undefined, props: {} },
    settled: async () => {
      while (pending.size > 0) await Promise.allSettled(pending)
    }
  }
}
