import { readFileSync } from "node:fs"

const [before, after] = process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, "utf8")))
const { lost, changed, added } = compare(before, after)
for (const [title, list] of Object.entries({ lost, changed, added })) {
  const isLoss = title === "lost"
  const shown = list.filter((line) => isLoss || !line.includes("/Chromium-v2/"))
  console.log(
    `${title}: ${list.length}, ${list.length - shown.length} of them in the browser's own files`
  )
  for (const line of shown) console.log(`  ${line}`)
}
process.exitCode = lost.length > 0 ? 1 : 0

function compare(first, second) {
  const [old, current] = [flat(first), flat(second)]
  const keys = [...old.keys()]
  return {
    lost: keys.filter((key) => !current.has(key)),
    changed: keys
      .filter((key) => current.has(key) && current.get(key) !== old.get(key))
      .map((key) => `${key}: ${old.get(key)} → ${current.get(key)}`),
    added: [...current.keys()].filter((key) => !old.has(key))
  }
}

function flat(value, path = []) {
  if (Array.isArray(value))
    return new Map(value.map((item) => [[...path, item].join(" / "), "there"]))
  if (typeof value !== "object" || value === null)
    return new Map([[path.join(" / "), String(value)]])
  return new Map(Object.entries(value).flatMap(([key, item]) => [...flat(item, [...path, key])]))
}
