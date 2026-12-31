const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0)

const capitalized = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)

export const typeName = (text: string): string => {
  const name = wordsOf(text)
    .map((word) => capitalized(word === word.toUpperCase() ? word.toLowerCase() : word))
    .join("")
  return /^[0-9]/.test(name) ? `V${name}` : name
}

const reservedWords = new Set(
  "all as assert break buf bundle catch const continue copy default defer dyn else ensures enum errdefer extern fail fails false fn for fork from if impl in is layer let linear loop match move mut namespace needs priv prop provide pub quote race race_ok recur region requires return scope self service shareable simd struct test trait true try type view where while with_timeout".split(
    " "
  )
)

export const fieldName = (text: string): string => {
  const name = wordsOf(text)
    .map((word) => word.toLowerCase())
    .join("_")
  return reservedWords.has(name) ? `${name}_` : name
}

export const camelCased = (field: string): string => {
  const [first = "", ...rest] = field.split("_")
  return first + rest.map(capitalized).join("")
}

const irregular: Readonly<Record<string, string>> = {
  media: "media",
  sandboxes: "sandbox",
  catalog: "catalog_item",
  queue: "queue_item"
}

export const singular = (word: string): string => {
  const known = irregular[word]
  if (known !== undefined) return known
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`
  if (word.endsWith("ses")) return word.slice(0, -2)
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word
}
