const SHOWN_LENGTH = 160

export const differencesIn = (one, other, rules, path = "") => {
  if (rules.leftOut(path)) return []
  if (isList(one) && isList(other)) return listDifferences(one, other, rules, path)
  if (isRecord(one) && isRecord(other)) return recordDifferences(one, other, rules, path)
  if (Object.is(one, other) || areTwins(one, other, rules)) return []
  return [{ path, one: shown(one), other: shown(other) }]
}

const isList = Array.isArray
const isRecord = (value) => typeof value === "object" && value !== null && !isList(value)
const areTwins = (one, other, { twins, arePlaces }) =>
  typeof one === "string" &&
  typeof other === "string" &&
  (arePlaces(one, other) || twins.areSame(one, other))

const listDifferences = (one, other, rules, path) => {
  const [left, right] = rules.inAnyOrder(path) ? inStep(one, other, rules) : [one, other]
  return Array.from({ length: Math.max(left.length, right.length) }, (_, at) =>
    differencesIn(left[at], right[at], rules, `${path}[]`)
  ).flat()
}

const inStep = (one, other, { twins }) => {
  const waiting = [...other]
  const matched = one.map((item) => {
    const id = twins.named(nameOf(item))
    const at = waiting.findIndex((candidate) => nameOf(candidate) === id)
    return at < 0 ? undefined : waiting.splice(at, 1)[0]
  })
  return [one, [...matched.map((item) => item ?? waiting.shift()), ...waiting]]
}

const nameOf = (item) => String(item?.id ?? item?.subjectId ?? "")

const recordDifferences = (one, other, rules, path) =>
  [...new Set([...Object.keys(one), ...Object.keys(other)])].flatMap((name) =>
    differencesIn(one[name], other[name], rules, `${path}.${name}`)
  )

const shown = (value) =>
  value === undefined ? "nothing" : JSON.stringify(value).slice(0, SHOWN_LENGTH)

export const gathered = () => {
  const groups = new Map()
  return {
    add: (route, question, found) => {
      for (const { path, one, other } of found) {
        const key = `${route} ${path}`
        const group = groups.get(key) ?? { route, path, count: 0, question, one, other }
        groups.set(key, { ...group, count: group.count + 1 })
      }
    },
    all: () => [...groups.values()].toSorted((a, b) => b.count - a.count)
  }
}
