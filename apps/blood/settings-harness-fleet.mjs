import { settingsComputers, computerPage } from "./settings-computers.mjs"
import { catalog } from "./settings-harness-catalog.mjs"
import { harnessesPanel, summary } from "./settings-harnesses.mjs"

const pageSize = 160
const compare = new Intl.Collator("en", { numeric: true, sensitivity: "base" })

async function report(computer) {
  try {
    const api = await computer.access()
    const records = await api.get("harnesses?include=lifecycle")
    const items = catalog(records)
    const needsSignIn = new Set(
      records.filter((h) => ["unauthenticated", "expired"].includes(h.auth?.state)).map((h) => h.id)
    )
    computer.current()
    return { computer, items, needsSignIn }
  } catch {
    return { computer }
  }
}

export function harnessFleet(local, connect, confirmed) {
  async function open(_, target) {
    if (target !== undefined || !connect || !local.write || !connect().length)
      return harnessesPanel(local, target)
    const computers = settingsComputers(local, connect, "harnesses", confirmed)
    if (computers.length === 1) return harnessesPanel(local)
    const reports = await Promise.all(computers.map(report))
    return overview(reports, 0)
  }
  const reload = () => {
    local.refresh()
    return open()
  }

  function overview(reports, offset) {
    const rows = []
    const byHarness = new Map()
    function details(computer, selected) {
      return async () => {
        const api = await computer.access()
        const page = await harnessesPanel(api, undefined, selected)
        computer.current()
        return computerPage(computer, page, reload)
      }
    }
    for (const { computer, items, needsSignIn } of reports) {
      const title = computer.label
      const actions = items ? [{ title: "Manage", run: details(computer) }] : []
      const count = items?.filter((item) => item.ready).length
      rows.push({
        title,
        detail: items ? count + " installed" : "Couldn’t load harnesses. Check the connection.",
        actions
      })
      for (const item of items ?? []) {
        if (!byHarness.has(item.id)) byHarness.set(item.id, { title: item.name, rows: [] })
        const parts = [summary(item)]
        if (needsSignIn.has(item.id) && item.ready && item.wanted) parts.push("Sign in required")
        byHarness.get(item.id).rows.push({
          title,
          detail: parts.join(" · "),
          actions: [{ title: "Details", run: details(computer, item) }]
        })
      }
    }
    const sections = [
      { title: "Computers", rows },
      ...Array.from(byHarness.values()).toSorted((a, b) => compare.compare(a.title, b.title))
    ]
    const groups = []
    let index = 0
    for (const group of sections) {
      const start = Math.max(0, offset - index)
      const end = Math.min(group.rows.length, offset + pageSize - index)
      if (start < end) groups.push({ ...group, rows: group.rows.slice(start, end) })
      index += group.rows.length
    }
    const actions = [{ title: "Refresh", run: reload }]
    if (index > offset + pageSize)
      actions.push({ title: "More", run: () => overview(reports, offset + pageSize) })
    const page = { title: "Harnesses", groups, actions }
    if (offset) page.back = () => overview(reports, offset - pageSize)
    return page
  }
  return open
}
