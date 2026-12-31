export const tell = (notify, params = {}) => ({ notify, params })
export const until = (name) => ({ until: name })

let revision = 0

const item =
  (edge) =>
  (kind, itemId, more = {}) =>
    tell(`item/${edge}`, {
      item: { itemId, kind, revision: ++revision, status: "inProgress", ...more }
    })

export const starts = item("started")
export const updates = item("updated")
export const completes = (kind, itemId, more = {}) =>
  item("completed")(kind, itemId, { status: "completed", ...more })

export const says = (text, itemId = "m1") =>
  tell("item/delta", { itemId, field: "text", delta: text })
export const begun = tell("turn/started", { turnId: "$command" })
export const ends = (more = {}) => tell("turn/completed", { turnId: "$command", ...more })

export const turn = (...moves) => [begun, ...moves, ends()]
export const base = { turns: { "": turn(says("Hello")) } }

export const hasText = (text) => (seen) => seen.payload?.content?.text === text
export const untilSaid = (side, text) => side.untilEvent(`"${text}" is said`, hasText(text))
