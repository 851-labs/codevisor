import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"

import { activityTarget } from "./activity.mjs"
import {
  copyResponse,
  originalResponse,
  pictureResponse,
  workspaceResponse
} from "./picture-wire.mjs"
import { validId } from "./records.mjs"
import { savePicture } from "./save-picture.mjs"
import { saveSource } from "./save-source.mjs"
import { selection } from "./staging.mjs"

function submitRoute(route) {
  return (
    validId(route) ||
    (typeof route === "string" && route.startsWith("bot:") && validId(route.slice(4)))
  )
}

export async function submission(line, submit) {
  const failed = { route: "@send", ok: false }
  if (!submit || !line.startsWith("@send:") || line.length > 65536) return failed
  try {
    const request = JSON.parse(line.slice(6))
    if (
      !submitRoute(request?.session) ||
      !validId(request.ticket) ||
      typeof request.retry !== "boolean"
    )
      return failed
    const delivery = await submit(request)
    if (!["accepted", "unknown", "blocked", "pending"].includes(delivery)) return failed
    return { route: "@send", ok: true, ticket: request.ticket, delivery }
  } catch {
    return failed
  }
}

export async function opening(line, start) {
  const failed = { route: "@launch", ok: false }
  if (!start || !line.startsWith("@launch:") || line.length > 65536) return failed
  try {
    const request = JSON.parse(line.slice(8))
    if (!validId(request?.ticket) || typeof request.retry !== "boolean") return failed
    return await start(request)
  } catch {
    return failed
  }
}

export async function runReader(
  program,
  cwd,
  input,
  open,
  {
    submit,
    botForm,
    addProject,
    start,
    favorite,
    pin,
    section,
    star,
    rename,
    attention,
    archive,
    toggle,
    files,
    picture,
    thumbnail,
    original,
    workspaceOriginal,
    close,
    preferences,
    offline
  }
) {
  const child = spawn(program, [offline ? "--snapshot" : "--reader"], {
    cwd,
    stdio: ["pipe", "pipe", "inherit"]
  })
  const done = once(child, "close").then(async (result) => {
    await close?.()
    return result
  })
  const ids = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") console.error("Unable to deliver worktree data")
  })
  child.stdin.write(input + "\n")
  async function read() {
    for await (const route of ids) {
      if (route.startsWith("@preferences:")) {
        const reply = preferences?.(route) ?? { route: "@preferences", ok: false }
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(reply) + "\n")
        continue
      }
      if (offline) {
        child.stdin.end()
        break
      }
      if (route.startsWith("@save-source:")) {
        const reply = await saveSource(route)
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(reply) + "\n")
        continue
      }
      if (route.startsWith("@save-picture:") || route.startsWith("@save-workspace-picture:")) {
        const reply = await savePicture(route, files, original, workspaceOriginal)
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(reply) + "\n")
        continue
      }
      if (
        route.startsWith("@picture:") ||
        route.startsWith("@copy-picture:") ||
        route.startsWith("@workspace-original:") ||
        route.startsWith("@workspace-picture:")
      ) {
        let parts
        if (route.startsWith("@workspace-picture:")) parts = await workspaceResponse(route, open)
        else if (route.startsWith("@workspace-original:"))
          parts = await originalResponse(route, workspaceOriginal)
        else if (route.startsWith("@picture:"))
          parts = await pictureResponse(route, files, picture, thumbnail)
        else parts = await copyResponse(route, files, original, workspaceOriginal)
        if (child.stdin.destroyed) break
        for (const bytes of parts) child.stdin.write(bytes)
        continue
      }
      if (route.startsWith("@stage:")) {
        const reply = await selection(route, files)
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(reply) + "\n")
        continue
      }
      if (route.startsWith("@bot-form:") || route.startsWith("@add-project:")) {
        const project = route.startsWith("@add-project:")
        const form = project ? addProject : botForm
        const key = project ? "@add-project" : "@bot-form"
        const reply = await form?.(route)
        if (child.stdin.destroyed) break
        const packet = reply && JSON.stringify(reply) + "\n"
        child.stdin.write(
          packet && Buffer.byteLength(packet) < 2 ** 20
            ? packet
            : JSON.stringify({ route: key, ok: false, reason: "unconfirmed" }) + "\n"
        )
        continue
      }
      if (/^@(toggle|pin|section|project-star|rename|attention|archive):/.test(route)) {
        const key = route.split(":", 1)[0]
        const change = {
          "@toggle": toggle,
          "@pin": pin,
          "@section": section,
          "@project-star": star,
          "@rename": rename,
          "@attention": attention,
          "@archive": archive
        }[key]
        const reply = (await change?.(route)) ?? { route: key, ok: false }
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(reply) + "\n")
        continue
      }
      if (route.startsWith("@favorite:")) {
        const reply = favorite?.(route) ?? { route: "@favorite", ok: false }
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(reply) + "\n")
        continue
      }
      if (route.startsWith("@send:") || route.startsWith("@launch:")) {
        const action = route.startsWith("@launch:")
          ? opening(route, start)
          : submission(route, submit)
        const receipt = await action
        if (child.stdin.destroyed) break
        child.stdin.write(JSON.stringify(receipt) + "\n")
        continue
      }
      if (
        route !== "@sidebar" &&
        route !== "@bots" &&
        route !== "@bot-choices" &&
        route !== "@bot-portraits" &&
        !botJumpRoute(route) &&
        !/^bot:[a-z0-9_-]{1,128}(?::[a-z0-9_-]{1,128}(?::[1-9]\d{0,15})?)?$/i.test(route) &&
        route !== "@models" &&
        !(route.startsWith("@parameters:") && Buffer.byteLength(route) <= 4096) &&
        route !== "@harnesses" &&
        route !== "@updates" &&
        route !== "@server-preferences" &&
        route !== "@settings-projects" &&
        route !== "@harness-refresh" &&
        !activityRoute(route) &&
        !/^(?:(?:file|tree|preview|archive):)?[a-z0-9_-]{1,128}$/i.test(route) &&
        !/^(?:info|links|media):(?:tree:\d{1,4}|bot:[a-z0-9_-]{1,128})$/i.test(route)
      ) {
        child.stdin.end()
        break
      }
      const reply = await open(route).catch(() => ({ route, ok: false, lines: [] }))
      if (child.stdin.destroyed) break
      const body = JSON.stringify(reply) + "\n"
      child.stdin.write(
        Buffer.byteLength(body) < 2 ** 20 ? body : JSON.stringify({ route, ok: false }) + "\n"
      )
    }
  }
  const [[code]] = await Promise.all([done, read()])
  process.exitCode = code ?? 1
}

export function botJumpRoute(route) {
  return (
    typeof route === "string" &&
    /^@bot-jump:[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(route)
  )
}

export function activityRoute(route) {
  if (!route.startsWith("work:") || route.length > 361) return false
  try {
    activityTarget(route)
    return true
  } catch {
    return false
  }
}
