import { baseBranch, refPart, safeProjectPath } from "./settings-projects.mjs"

export const selectBase = /^review:branch:(tree:\d{1,4}):base:([1-9]\d{0,14}):(0|[1-9]\d{0,3})$/

function selectable(name) {
  return (
    typeof name === "string" &&
    name !== "HEAD" &&
    Buffer.byteLength(name) <= 512 &&
    safeProjectPath("/refs/" + name) &&
    name.split("/").every(refPart)
  )
}

async function branchOptions(get, path) {
  const result = await get("fs/git/refs?" + new URLSearchParams({ path }))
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

export async function branchComparison(get, scope, selected) {
  const { path } = scope
  const options = await branchOptions(get, path).catch(() => ({ choices: [], partial: true }))
  const current = options.choices.find((ref) => ref.name === selected?.name)
  if (selected && (!current || current.remote !== selected.remote))
    throw new Error("Branch unavailable")
  const base = selected?.name ?? baseBranch(scope.projectBase)
  const query = new URLSearchParams({ path, mode: "branch" })
  if (base) query.set("base", base)
  const result = await get("fs/git/diff?" + query).catch(() => undefined)
  if (result && base && result.base !== base) throw new Error("Unexpected comparison branch")
  return { result, ...options, base }
}
