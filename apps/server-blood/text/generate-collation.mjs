import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const RANGES = [
  [0x0, 0x590],
  [0x1e00, 0x2070],
  [0x20a0, 0x20c1],
  [0x2100, 0x2150]
]
const EXPANDED = 0x80000000

const collator = (sensitivity) => new Intl.Collator("en", { sensitivity }).compare
const byBase = collator("base")
const byAccent = collator("accent")
const byVariant = collator("variant")

const covered = RANGES.flatMap(([from, to]) =>
  Array.from({ length: to - from }, (_, index) => String.fromCodePoint(from + index))
)
const parts = (character) => [...character.normalize("NFD")]
const single = [...new Set(covered.flatMap(parts))]
const isMark = (character) =>
  byBase(`a${character}`, "a") === 0 && byAccent(`a${character}`, "a") !== 0
const ignored = (character) => byVariant(`a${character}`, "a") === 0
const marks = single.filter(isMark)
const letters = single.filter((character) => !isMark(character) && !ignored(character))

const ranks = (characters, compare, wrap = (character) => character) => {
  const sorted = characters.toSorted((a, b) => compare(wrap(a), wrap(b)))
  const ranked = new Map()
  let rank = 0
  sorted.forEach((character, index) => {
    if (index === 0 || compare(wrap(sorted[index - 1]), wrap(character)) !== 0) rank += 1
    ranked.set(character, rank)
  })
  return ranked
}

const primary = ranks(letters, byBase)
const secondary = ranks(marks, byAccent, (mark) => `a${mark}`)
const classes = Map.groupBy(letters, (character) => primary.get(character))
const variants = new Map([...classes.values()].flatMap((members) => [...ranks(members, byVariant)]))
const plain = new Map([...classes].map(([rank, members]) => [rank, members.toSorted(byVariant)[0]]))
const pictures = Math.min(...["$", "\u00a4", "\u20ac"].map((sign) => primary.get(sign)))
const primaryOf = (character) => {
  const rank = primary.get(character)
  return rank < pictures ? rank : rank + 1
}
const accentOf = (character) => {
  const base = plain.get(primary.get(character))
  if (byAccent(base, character) === 0) return 1
  return 2 + marks.filter((mark) => byAccent(base + mark, character) < 0).length
}

const weightOf = (character) => {
  if (primary.has(character)) {
    return primaryOf(character) * 0x10000 + accentOf(character) * 0x100 + variants.get(character)
  }
  if (secondary.has(character)) return (secondary.get(character) + 1) * 0x100 + 1
  return 0
}

const expansions = []
const entryFor = (character) => {
  const weights = parts(character).map(weightOf)
  if (weights.length === 1) return weights[0]
  const at = expansions.length
  expansions.push(...weights)
  return EXPANDED + weights.length * 0x10000 + at
}

const entries = covered.map(entryFor)
const list = (name, values) =>
  `priv const ${name}: [u32; ${values.length}] = [\n${Array.from(
    { length: Math.ceil(values.length / 16) },
    (_, row) => `    ${values.slice(row * 16, row * 16 + 16).join(", ")},`
  ).join("\n")}\n]\n`

writeFileSync(
  fileURLToPath(new URL("collation_table.blood", import.meta.url)),
  [
    "namespace server.text\n",
    `priv const LAST_PRIMARY: u32 = ${Math.max(...primary.values()) + 1}`,
    `priv const PICTURE_PRIMARY: u32 = ${pictures}`,
    `priv const DIGIT_PRIMARY: u32 = ${primaryOf("0")}\n`,
    list(
      "RANGE_STARTS",
      RANGES.map(([from]) => from)
    ),
    list(
      "RANGE_ENDS",
      RANGES.map(([, to]) => to)
    ),
    list("WEIGHTS", entries),
    list("EXPANSIONS", expansions)
  ].join("\n")
)
console.log({
  letters: letters.length,
  marks: marks.length,
  entries: entries.length,
  expansions: expansions.length,
  classes: classes.size
})
