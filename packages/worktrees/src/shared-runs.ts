interface Line<A> {
  readonly running: Promise<A>
  next?: Promise<A>
}

export type ShareRun<A> = (key: string, work: () => Promise<A>) => Promise<A>

export const shareRuns = <A>(): ShareRun<A> => {
  const lines = new Map<string, Line<A>>()

  const start = (key: string, work: () => Promise<A>): Promise<A> => {
    const line: Line<A> = { running: work() }
    lines.set(key, line)
    const finish = (): void => {
      if (line.next === undefined) lines.delete(key)
    }
    line.running.then(finish, finish)
    return line.running
  }

  return (key, work) => {
    const line = lines.get(key)
    if (line === undefined) return start(key, work)

    const startNext = (): Promise<A> => start(key, work)
    line.next ??= line.running.then(startNext, startNext)
    return line.next
  }
}
