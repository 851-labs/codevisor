const limit = 600000

function part(items, start, count, size, budget) {
  let end = start
  while (end < items.length && end - start < count) {
    const cost = size(items[end])
    if (cost > budget) break
    budget -= cost
    end++
  }
  if (start === end && items.length) throw new Error("Feed item too large")
  return end
}

export function feedWindow() {
  const anchors = []
  let last = 0
  let local = false

  function reset() {
    anchors.length = 0
    last = 0
    local = false
  }

  function select(task, rows, key, count, size, budget = limit) {
    if (task === "previous") anchors.pop()
    let start = 0
    while (anchors.length) {
      start = rows.findIndex((row) => key(row) === anchors.at(-1))
      if (start > 0) break
      anchors.pop()
      start = 0
    }
    let end = part(rows, start, count, size, budget)
    let shifted = task === "previous"
    if (task === "older" && end < rows.length && end <= last) {
      anchors.push(key(rows[end]))
      start = end
      end = part(rows, start, count, size, budget)
      shifted = true
    }
    last = end
    local = end < rows.length
    return {
      selected: rows.slice(start, end),
      newer: start > 0,
      shifted,
      more: local
    }
  }

  function timeline(task, rows, bytes, more) {
    const size = (row) => row.posts.reduce((sum, post) => sum + bytes(post), 240)
    const page = select(task, rows, (row) => row.root, 80, size)
    return { ...page, more: page.more || more }
  }

  function thread(task, row, bytes) {
    const [root, ...replies] = row.posts
    const budget = limit - bytes(root) - 240
    const page = select(task, replies.toReversed(), (post) => post.id, 120, bytes, budget)
    return {
      ...page,
      more: page.more || row.total > row.posts.length,
      selected: [{ ...row, posts: [root, ...page.selected.toReversed()] }]
    }
  }

  return {
    reset,
    timeline,
    thread,
    get older() {
      return local
    },
    get newer() {
      return anchors.length > 0
    }
  }
}
