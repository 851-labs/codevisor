export interface PendingCalls<Context> {
  readonly start: (context: Context) => { readonly id: number; readonly settled: Promise<unknown> }
  readonly context: (id: number) => Context | undefined
  readonly resolve: (id: number, result: unknown) => Context | undefined
  readonly reject: (id: number, cause: Error) => Context | undefined
  readonly rejectAll: (cause: (context: Context) => Error) => void
  readonly settleAll: (outcome: (context: Context) => Outcome) => void
}

export type Outcome = { readonly result: unknown } | { readonly error: Error }

export const makePendingCalls = <Context>(): PendingCalls<Context> => {
  let nextId = 0
  const pending = new Map<number, Waiting<Context>>()

  const settle = (id: number, finish: (waiting: Waiting<Context>) => void): Context | undefined => {
    const waiting = pending.get(id)
    if (waiting === undefined) return undefined

    pending.delete(id)
    finish(waiting)
    return waiting.context
  }

  return {
    start: (context) => {
      nextId += 1
      const id = nextId
      const settled = new Promise<unknown>((resolve, reject) => {
        pending.set(id, { context, resolve, reject })
      })
      return { id, settled }
    },
    context: (id) => pending.get(id)?.context,
    resolve: (id, result) => settle(id, (waiting) => waiting.resolve(result)),
    reject: (id, cause) => settle(id, (waiting) => waiting.reject(cause)),
    rejectAll: (cause) => {
      for (const id of pending.keys())
        settle(id, (waiting) => waiting.reject(cause(waiting.context)))
    },
    settleAll: (outcome) => {
      for (const id of pending.keys()) {
        settle(id, (waiting) => {
          const decided = outcome(waiting.context)
          if ("error" in decided) waiting.reject(decided.error)
          else waiting.resolve(decided.result)
        })
      }
    }
  }
}

interface Waiting<Context> {
  readonly context: Context
  readonly resolve: (result: unknown) => void
  readonly reject: (cause: Error) => void
}
