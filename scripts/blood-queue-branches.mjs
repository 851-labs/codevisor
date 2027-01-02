const SYSTEMS = new Set(["linux", "mac", "windows"])
const LATE_AFTER_MS = 60 * 60_000
const TESTS = /^[\w./-]+(?: [\w./-]+)*$/

export function narrowed(text) {
  if (text === undefined) return {}
  const [system, ...tests] = text.trim().split(/\s+/)
  return { system, ...(tests.length > 0 ? { tests: tests.join(" ") } : {}) }
}

export function nameOf({ check, scope, system, tests, branch, isOnMain }) {
  const words = [check, system, tests, `(${scope})`]
  if (branch !== undefined && !isOnMain) words.push(`of ${branch}`)
  return words.filter(Boolean).join(" ")
}

const systemsOf = (settings, run) =>
  SYSTEMS.has(run.system) ? [run.system] : settings.checks[run.check].systems

const shareSystem = (settings, one, other) =>
  systemsOf(settings, one).some((system) => systemsOf(settings, other).includes(system))

const replaces = (settings, one, other) =>
  one.branch === other.branch && one.check === other.check && shareSystem(settings, one, other)

export function expectedUse(settings, run) {
  const whole = settings.checks[run.check]
  if (whole.systems?.length === 1 || !SYSTEMS.has(run.system)) return whole
  return { jobs: 1, macs: run.system === "mac" ? 1 : 0 }
}

const isWish = (settings, run) =>
  run.check in settings.checks &&
  !settings.checks[run.check].onlyMain &&
  !run.isOnMain &&
  !run.isFromQueue &&
  run.conclusion === "skipped" &&
  (run.tests === undefined || TESTS.test(run.tests))

export function wishesIn({ settings, runs }) {
  const newestFirst = runs.toSorted((one, other) => other.started - one.started)
  const answered = newestFirst.filter((run) => run.isFromQueue && !run.isOnMain)
  const wishes = []
  for (const run of newestFirst.filter((each) => isWish(settings, each))) {
    const isAnswered = answered.some(
      (other) => other.started >= run.started && replaces(settings, other, run)
    )
    if (isAnswered || wishes.some((other) => replaces(settings, other, run))) continue
    const { check, branch, system, tests, started } = run
    wishes.push({ check, branch, system, tests, scope: "branch", since: started })
  }
  return wishes.toReversed()
}

export function replacedBy({ settings, active, wishes }) {
  return active.filter(
    (run) =>
      run.isFromQueue &&
      !run.isOnMain &&
      wishes.some((wish) => wish.since > run.started && replaces(settings, wish, run))
  )
}

const isLate = (wish, now) => now - wish.since > LATE_AFTER_MS

const isBusyWith = (settings, runs, wish) =>
  runs.some((run) => run.branch === wish.branch && shareSystem(settings, run, wish))

const useOfBranches = (settings, runs) =>
  runs
    .map((run) => run.use ?? expectedUse(settings, run))
    .reduce((sum, use) => ({ jobs: sum.jobs + use.jobs, macs: sum.macs + use.macs }), {
      jobs: 0,
      macs: 0
    })

export function keptForBranches({ settings, active, wishes, now }) {
  const running = active.filter(({ isOnMain }) => !isOnMain)
  const waiting = wishes.filter((wish) => !isBusyWith(settings, running, wish))
  if (waiting.length === 0) return { jobs: 0, macs: 0 }
  const used = useOfBranches(settings, running)
  const oldest = expectedUse(settings, waiting[0])
  const own = { jobs: settings.branchesOwn, macs: 1 }
  const share = isLate(waiting[0], now)
    ? { jobs: Math.max(own.jobs, oldest.jobs), macs: Math.max(own.macs, oldest.macs) }
    : own
  const wantsMac = waiting.some((wish) => expectedUse(settings, wish).macs > 0)
  return {
    jobs: Math.max(0, Math.min(share.jobs, settings.branches) - used.jobs),
    macs: wantsMac ? Math.max(0, share.macs - used.macs) : 0
  }
}

export function nextBranchRuns({ settings, active, wishes, left, now }) {
  const running = active.filter(({ isOnMain }) => !isOnMain)
  const used = useOfBranches(settings, running)
  const room = { jobs: Math.min(left.jobs, settings.branches - used.jobs), macs: left.macs }
  const starts = []
  for (const wish of wishes) {
    if (isBusyWith(settings, [...running, ...starts], wish)) continue
    const { jobs, macs } = expectedUse(settings, wish)
    if (jobs > room.jobs || macs > room.macs) {
      if (isLate(wish, now)) break
      continue
    }
    room.jobs -= jobs
    room.macs -= macs
    starts.push(wish)
  }
  return starts
}
