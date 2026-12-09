export interface BuildWork {
  readonly swiftCompiles: ReadonlyMap<string, number>
  readonly links: ReadonlyArray<string>
  readonly scripts: ReadonlyArray<string>
}

const swiftCompile =
  /^SwiftCompile \S+ (\S+) (\/.+?\.swift) \(in target '([^']+)' from project '[^']+'\)$/
const link = /^Ld (\/.+?) normal(?: \S+)? \(in target '([^']+)' from project '[^']+'\)$/
const script = /^PhaseScriptExecution (.+?) \/.+ \(in target '([^']+)' from project '[^']+'\)$/

export function buildWork(log: string): BuildWork {
  const compiled = new Map<string, Set<string>>()
  const links: Array<string> = []
  const scripts: Array<string> = []
  for (const line of log.split("\n")) {
    const compile = swiftCompile.exec(line)
    if (compile !== null) {
      const [, arch = "", file = "", target = ""] = compile
      const files = compiled.get(target) ?? new Set()
      compiled.set(target, files.add(`${arch} ${file}`))
      continue
    }
    const linked = link.exec(line)
    if (linked !== null) links.push(`${linked[2]}: ${linked[1]}`)
    const ran = script.exec(line)
    if (ran !== null) scripts.push(`${ran[2]}: ${ran[1]?.replaceAll("\\ ", " ")}`)
  }
  return {
    swiftCompiles: new Map(
      [...compiled].map(([target, files]) => [target, files.size] as const).toSorted(byCount)
    ),
    links,
    scripts
  }
}

export const totalSwiftCompiles = (work: BuildWork): number =>
  [...work.swiftCompiles.values()].reduce((sum, count) => sum + count, 0)

function byCount(a: readonly [string, number], b: readonly [string, number]): number {
  return b[1] - a[1] || (a[0] < b[0] ? -1 : 1)
}
