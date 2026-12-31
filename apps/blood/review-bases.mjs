import { baseBranch, refPart, safeProjectPath } from "./settings-projects.mjs"

export function branchComparison(refs, scope, { tab, selected, previous, choosing }) {
  const project = baseBranch(scope.projectBase)
  if (scope.projectBase != null && !project) throw new Error("Invalid project base")
  const base = selected?.name ?? project
  if (refs === undefined) return { base, resolved: base, choices: [], partial: true }

  const { currentBranch, defaultBase } = refs
  if (currentBranch != null && !validHead(currentBranch)) throw new Error("Invalid HEAD")
  if (defaultBase != null && !selectable(defaultBase)) throw new Error("Invalid default base")
  const options = branchOptions(refs)
  const resolved = base || automaticBase(defaultBase, previous, tab)
  if (resolved && (tab || selected)) verifyChoice(options.choices, resolved, selected, previous)
  const override = choosing && base === project ? undefined : selected
  return { ...options, base, resolved, override, currentBranch, defaultBase }
}

export function verifyBase(options, result, tab) {
  if (!options) {
    if (result.base !== undefined) throw new Error("Unexpected base")
    return
  }
  if (!selectable(result.base)) throw new Error("Invalid base")
  if (options.resolved && result.base !== options.resolved) throw new Error("Unexpected base")
  if (tab && !options.choices.some((ref) => ref.name === result.base))
    throw new Error("Missing base")
}

function automaticBase(defaultBase, previous, tab) {
  if (defaultBase) return defaultBase
  if (tab && (defaultBase === null || previous?.defaultBase !== undefined))
    throw new Error("Missing default base")
  return previous?.scope.projectBase ? undefined : previous?.header.base
}

function verifyChoice(choices, name, selected, previous) {
  const current = choices.find((ref) => ref.name === name)
  const prior = selected ?? previous?.header.bases.find((ref) => ref.name === name)
  if (!current || (prior && current.remote !== prior.remote)) throw new Error("Branch unavailable")
}

function validHead(value) {
  return (
    typeof value === "string" && value.length > 0 && value.isWellFormed() && !/\p{Cc}/u.test(value)
  )
}

export function selectable(name) {
  return (
    typeof name === "string" &&
    name !== "HEAD" &&
    Buffer.byteLength(name) <= 512 &&
    safeProjectPath("/refs/" + name) &&
    name.split("/").every(refPart)
  )
}

function branchOptions(result) {
  if (!Array.isArray(result.branches)) throw new Error("Missing branches")
  const byName = new Map()
  for (const ref of result.branches) {
    if (typeof ref?.remote !== "boolean" || !selectable(ref.name)) continue
    const { name, remote } = ref
    byName.set(name, byName.has(name) ? null : { name, remote })
  }
  const choices = []
  let total = 0
  for (const item of byName.values()) {
    if (!item) continue
    total += Buffer.byteLength(JSON.stringify(item)) + 1
    if (total > 174080 || choices.length === 4096) return { choices, partial: true }
    choices.push(item)
  }
  return { choices, partial: false }
}
