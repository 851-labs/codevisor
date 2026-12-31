import { isDeepStrictEqual } from "node:util"

import { feedActions } from "./feed-actions.mjs"
import { feedMedia } from "./feed-media.mjs"
import { feedPeople, sameFeedPerson } from "./feed-records.mjs"
import { feedReplicas, FeedUnavailable } from "./feed-replicas.mjs"
import { feedEnabled } from "./settings-developer.mjs"

function check(value) {
  if (!value) throw new Error("Feed machine unavailable")
}

function source(options) {
  return {
    machine: options.machine,
    get: options.get,
    media: feedMedia(options.get),
    actions: feedActions(options)
  }
}

export function connectedFeed(transport, info, files, assets, routes) {
  const { feedLocal: local, feedRelay: relay } = assets ?? {}
  if (transport.sandbox || !local || !relay) return undefined
  async function verify() {
    await transport.ready()
    await transport.checkMachine()
    check(await feedEnabled(local))
    check(await feedEnabled(transport.feedGet))
  }
  async function get(path) {
    if (path !== "feature-flags") {
      try {
        await verify()
      } catch {
        throw new FeedUnavailable("Feed connection unavailable")
      }
    } else {
      await transport.ready()
      check(await feedEnabled(local))
    }
    const result = await transport.feedGet(path)
    await transport.checkMachine()
    return result
  }
  const peer = source({
    machine: info.id,
    get,
    files,
    async write(method, path, body, validate) {
      return transport.write(
        method,
        path,
        body,
        async () => {
          await validate()
          await verify()
        },
        "feed"
      )
    }
  })
  function session(id) {
    const row = routes.get(id)
    return row?.id === id && row.serverId === info.id ? { session: id, relay } : {}
  }
  return { ...peer, verify, session, name: assets.machineName }
}

export function feedSources(options, peers) {
  const local = source(options)
  const all = () => [local, ...peers()]
  const label = (item) => (item === local ? "This Mac" : (item?.name?.() ?? ""))
  const history = feedReplicas(local, peers)
  const attempts = new Map()
  let active = new Set()

  function clearMedia() {
    for (const item of active) item.media.clear()
    active.clear()
  }

  function offer(posts) {
    if (!history.tracking) {
      active.add(local)
      return local.media.offer(posts)
    }
    const grouped = new Map()
    for (const post of posts) {
      const item = history.destination(post, true)
      if (!grouped.has(item)) grouped.set(item, [])
      grouped.get(item).push(post)
    }
    for (const old of active) if (!grouped.has(old)) old.media.clear()
    active = new Set(grouped.keys())
    const files = new Map()
    for (const [item, group] of grouped) {
      for (const [id, attachments] of item.media.offer(group)) files.set(id, attachments)
    }
    return files
  }

  async function directory() {
    const machines = history.tracking ? history.available() : [local]
    const lists = await Promise.allSettled(
      machines.map(async (item) => feedPeople(await item.get("feed/people")).people)
    )
    const people = []
    const seen = new Set()
    for (const result of lists) {
      if (result.status !== "fulfilled") continue
      for (const person of result.value) {
        const key = JSON.stringify([person.machineId, person.agentId])
        if (person.kind === "user" || seen.has(key)) continue
        seen.add(key)
        people.push(person)
      }
    }
    return people
  }

  async function change(input, post, people) {
    const key = post?.id ?? ""
    const publishing = input.task === "post"
    let selected = local
    if (history.tracking) selected = history.destination(post, publishing)
    if (publishing) {
      const prior = attempts.get(key)
      const draft = {
        text: input.text,
        attachments: input.attachments ?? [],
        mentions: input.mentions ?? []
      }
      if (prior && isDeepStrictEqual(prior.draft, draft)) {
        check(prior.source === selected)
        if (post) check(sameFeedPerson(prior.post.author, post.author))
      }
      attempts.set(key, { draft, source: selected, post })
    }
    if (selected !== local) await selected.verify()
    const receipt = await selected.actions.change(input, post, people)
    if (history.tracking) history.save(selected, receipt)
    if (publishing) attempts.delete(key)
    return receipt
  }

  return {
    history,
    heading() {
      const readable = history.available()
      if (!readable.some((item) => item !== local)) return {}
      return { computers: readable.length }
    },
    location(post) {
      const readable = history.available()
      if (!readable.some((item) => item !== local)) return {}
      return {
        machine: label(readable.find((item) => item.machine === post.machineId)),
        reply_via: label(history.destination(post, true))
      }
    },
    offer,
    change,
    directory,
    media: local.media,
    clearMedia,
    clear() {
      clearMedia()
      history.clear()
      attempts.clear()
      for (const item of all()) item.actions.clear()
    },
    session(person) {
      if (person.kind === "user") return {}
      const holder = history.available().find((item) => item.machine === person.machineId)
      return holder?.session?.(person.agentId) ?? {}
    }
  }
}
