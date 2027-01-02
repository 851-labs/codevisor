const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi
const HOLE = "<id>"

export const makeTwins = () => {
  const there = new Map()
  const back = new Map()

  const pair = (one, other) => {
    const [known, origin] = [there.get(one), back.get(other)]
    if (known === undefined && origin === undefined) {
      there.set(one, other)
      back.set(other, one)
      return true
    }
    return known === other && origin === one
  }

  return {
    areSame: (one, other) => {
      if (one.replaceAll(ID, HOLE) !== other.replaceAll(ID, HOLE)) return false
      const ids = idsIn(other)
      return idsIn(one).every((id, at) => id === ids[at] || pair(id, ids[at]))
    },
    named: (text) => text.replaceAll(ID, (id) => there.get(id.toLowerCase()) ?? id)
  }
}

const idsIn = (text) => (text.match(ID) ?? []).map((id) => id.toLowerCase())
