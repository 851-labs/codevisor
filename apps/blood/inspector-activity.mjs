import { inspectorMetrics, usageRoute } from "./inspector-metrics.mjs"
import { inspectorTasks } from "./inspector-tasks.mjs"
import { machineSample } from "./machine-sample.mjs"
import { relativeMenu } from "./relative-menu.mjs"

const overview = /^@overview:([A-Za-z0-9_-]{1,128})$/
const machine = /^@machine-stats:[1-9]\d{0,19}$/
const action =
  /^@(task-output|end-task):([A-Za-z0-9_-]{1,128}):([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/

export function inspectorRoute(line) {
  return (
    typeof line === "string" &&
    (overview.test(line) || machine.test(line) || action.test(line) || !!usageRoute(line))
  )
}

export function inspectorActivity(source, get, post, verifyTab, write) {
  const { info, routes } = source
  const tasks = inspectorTasks({ info, routes, get, post, verifyTab, project: source.project })
  const metrics = inspectorMetrics({ info, routes, get, post, verifyTab })
  let inflight
  const menu = relativeMenu({ ...source, verifyTab, get, write })

  function offer(owner, listing, page, reply, fresh) {
    metrics.offer(owner, listing, page, reply)
    if (!fresh || !reply.ok || reply.route !== owner.id || routes.get(owner.id) !== owner) return
    try {
      const family = menu.family(owner.id, listing, fresh)
      if (!family.parent && !family.children.length) return
      if (Buffer.byteLength(JSON.stringify({ ...reply, family })) + 1 < 1024 * 1024)
        reply.family = family
    } catch {
      return
    }
  }

  async function load(line, id) {
    const navigation = await get("navigation")
    const family = menu.family(id, navigation)
    const rows = await tasks.list(id, navigation)
    return { route: line, ok: true, overview: { ...family, tasks: rows } }
  }

  async function request(line) {
    if (machine.test(line)) {
      let latency
      const data = await get("machine/stats", AbortSignal.timeout(3000), undefined, (ms) => {
        latency = ms
      })
      const sample = machineSample(data, latency)
      if (!sample) return { route: line, ok: false }
      return { route: line, ok: true, machine_stats: sample }
    }
    const usage = usageRoute(line)
    if (usage) return metrics.load(line, usage)
    const chat = overview.exec(line)
    if (chat) return load(line, chat[1])
    const [, name, route, id] = action.exec(line)
    const stop = name === "end-task"
    const result = await tasks.action({ route, id, action: stop ? "stop" : "output" })
    if (!result.ok || stop) return { route: line, ok: result.ok }
    const { output, status, truncated } = result
    return { route: line, ok: true, task_output: { output, status, truncated } }
  }

  function poll(route) {
    if (!inspectorRoute(route)) throw new Error("Invalid inspector request")
    const owner = machine.test(route)
      ? info
      : routes.get(overview.exec(route)?.[1] ?? usageRoute(route)?.[1] ?? action.exec(route)[2])
    const pending = { route, ok: true, waiting: true }
    if (inflight) {
      if (!inflight.reply) return pending
      const done = inflight
      inflight = undefined
      if (done.route === route) {
        if (done.owner !== owner) return { route, ok: false }
        return done.reply
      }
    }
    if (!owner || owner.path) return { route, ok: false }
    const job = { route, owner }
    inflight = job
    request(route).then(
      (reply) => {
        job.reply = reply
      },
      () => {
        job.reply = { route, ok: false }
      }
    )
    return pending
  }
  return { poll, offer, action: menu.select }
}
