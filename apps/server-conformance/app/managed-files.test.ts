import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, it, vi } from "vitest"

import { completedItem, done, notify, startedItem } from "../runner/codex-scripts.mjs"
import { type JsonFields, shaped } from "./reading.js"
import { storedFiles } from "./stand-in-files.js"
import {
  greeting,
  PATIENCE,
  startSandbox,
  turnsEnded,
  type SandboxOptions
} from "./stand-in-sandbox.js"

const PART_BYTES = 1024 * 1024
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)

const open = async (options: SandboxOptions = {}) => {
  const sandbox = await startSandbox({ codex: greeting({ "": [done()] }), ...options })
  const files = storedFiles(sandbox)
  const base = `${sandbox.machine.url}/v1/files`
  const upload = async (body: Buffer, mimeType: string, name = "../private.png") => {
    const answer = await fetch(`${base}?name=${encodeURIComponent(name)}`, {
      method: "POST",
      body: new Uint8Array(body),
      headers: { "content-type": mimeType }
    })
    expect(answer.status).toBe(201)
    return shaped<JsonFields>(await answer.json())
  }
  return { ...sandbox, ...files, base, upload }
}

it("stores a sealed picture with its preview, and gives the agent the original", async () => {
  const sandbox = await open()
  const file = await sandbox.upload(PNG, "image/png")
  expect(file).toMatchObject({ mimeType: "image/png", kind: "image", sizeBytes: PNG.length })
  expect(file["name"]).not.toContain("/")
  expect([...sandbox.stored.keys()].toSorted()).toEqual(
    ["", "/0", "/1"].map((part) => `${file["id"]}${part}`)
  )
  expect(sandbox.stored.get(file["id"])!.toString()).not.toContain(file["name"])
  expect(sandbox.stored.get(`${file["id"]}/0`)!.includes(PNG)).toBe(false)

  const preview = await fetch(`${sandbox.base}/${file["id"]}?preview=1`)
  expect(preview.headers.get("content-type")).toBe("image/png")
  expect(Buffer.from(await preview.arrayBuffer()).subarray(0, 8)).toEqual(PNG.subarray(0, 8))

  sandbox.reads.length = 0
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  const refs = [
    {
      fileId: file["id"],
      name: "../../bad",
      mimeType: "image/png",
      kind: "image",
      sizeBytes: PNG.length
    }
  ]
  await sandbox.prompt(chat, "Look", { attachments: refs })
  await turnsEnded(chat)
  expect(sandbox.reads).toEqual([])
  const input = sandbox
    .logOf("codex")
    .find(({ method, params }) => method === "turn/start" && params.input.length > 1)?.params.input
  const picture = input.find(({ type }: { type: string }) => type !== "text")
  expect(JSON.stringify(picture)).toMatch(
    picture.type === "localImage"
      ? /private\.png/
      : new RegExp(PNG.toString("base64").replaceAll("+", "\\+"))
  )
})

it("downloads a picture from another machine again, and refuses a damaged one", async () => {
  const sandbox = await open()
  const file = await sandbox.upload(PNG, "image/png")
  rmSync(join(sandbox.data, "runner-files"), { recursive: true, force: true })
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  const attachments = [
    {
      fileId: file["id"],
      name: "x.png",
      mimeType: "image/png",
      kind: "image",
      sizeBytes: PNG.length
    }
  ]

  await sandbox.prompt(chat, "Look", { attachments })
  await turnsEnded(chat)
  expect(sandbox.reads).toContain(`${file["id"]}/0`)

  rmSync(join(sandbox.data, "runner-files"), { recursive: true, force: true })
  sandbox.stored.set(`${file["id"]}/0`, sandbox.stored.get(`${file["id"]}/1`)!)
  await sandbox.prompt(chat, "Look again", { attachments })
  await vi.waitFor(() => expect(chat.events.at(-1)?.kind).toBe("session.error"), PATIENCE)
  expect(
    sandbox
      .logOf("codex")
      .filter(({ method, params }) => method === "turn/start" && params.threadId !== "title-thread")
  ).toHaveLength(1)
})

it("only downloads the parts a requested range needs", async () => {
  const sandbox = await open()
  const data = randomBytes(2 * PART_BYTES + 3)
  const { id } = await sandbox.upload(data, "application/octet-stream", "data.bin")
  const url = `${sandbox.base}/${id}`
  expect((await fetch(`${url}?preview=1`)).status).toBe(404)
  expect((await fetch(url, { method: "HEAD" })).headers.get("content-length")).toBe(
    String(data.length)
  )
  expect((await fetch(url, { headers: { range: "bytes=9999999-" } })).status).toBe(416)

  sandbox.reads.length = 0
  const range = await fetch(url, {
    headers: { range: `bytes=${PART_BYTES - 2}-${PART_BYTES + 1}` }
  })
  expect(range.status).toBe(206)
  expect(Buffer.from(await range.arrayBuffer())).toEqual(
    data.subarray(PART_BYTES - 2, PART_BYTES + 2)
  )
  expect(sandbox.reads).toEqual([id, `${id}/0`, `${id}/1`])
  expect(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(data)).toBe(true)
  expect((await fetch(`${sandbox.base}/00000000-0000-4000-8000-000000000000`)).status).toBe(404)
})

it("uploads a generated picture once even when the cloud's answer is lost", async () => {
  const picture = {
    type: "imageGeneration",
    id: "i1",
    status: "completed",
    result: PNG.toString("base64")
  }
  const sandbox = await open({
    codex: greeting({
      draw: [startedItem({ type: "imageGeneration", id: "i1" }), completedItem(picture), done()]
    })
  })
  const chat = sandbox.chats.newChat()
  const refused: Array<string> = []
  sandbox.cloud.answers.unshift(({ path, body }) => {
    if (
      !path.endsWith("/events") ||
      refused.length > 0 ||
      !JSON.stringify(body).includes("image_generation")
    )
      return undefined
    refused.push(JSON.stringify(body["events"]))
    return { status: 500, value: {} }
  })
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "draw")
  await turnsEnded(chat)

  expect(refused).toHaveLength(1)
  const drawn = chat.events.filter(({ payload }) => payload["rawOutput"]?.attachment !== undefined)
  expect(drawn).toHaveLength(1)
  const saved = drawn[0]?.payload["rawOutput"].attachment
  expect(saved).toMatchObject({ kind: "image" })
  expect(refused[0]).toContain(saved.fileId)
  expect(JSON.stringify(chat.events)).not.toContain(PNG.toString("base64"))
  expect([...sandbox.stored.keys()].filter((name) => !name.includes("/"))).toHaveLength(1)
})

const says = (text: string) => notify("item/agentMessage/delta", { itemId: "m", delta: text })

it("keeps the files an answer links to, and nothing outside the project", async () => {
  const link = process.platform === "win32" ? "linked/outside.zip" : "outside.zip"
  const words =
    "See [shots](shots.zip), ![six](<Six Ready.png>), [out](../outside.zip), [link](" +
    link +
    ") and `[code](sample.txt)`."
  const answer = [
    startedItem({ type: "agentMessage", id: "m" }),
    says(words.slice(0, 20)),
    says(words.slice(20)),
    completedItem({ type: "agentMessage", id: "m", text: words }),
    done()
  ]
  const sandbox = await open({ codex: greeting({ show: answer }) })
  writeFileSync(join(sandbox.folder, "Six Ready.png"), PNG)
  writeFileSync(join(sandbox.folder, "shots.zip"), "original")
  writeFileSync(join(sandbox.folder, "sample.txt"), "ignore")
  mkdirSync(join(sandbox.base === "" ? "" : sandbox.home, "elsewhere"))
  writeFileSync(join(sandbox.folder, "..", "outside.zip"), "private")
  if (process.platform === "win32") {
    const elsewhere = join(sandbox.home, "elsewhere")
    writeFileSync(join(elsewhere, "outside.zip"), "private")
    symlinkSync(elsewhere, join(sandbox.folder, "linked"), "junction")
  } else symlinkSync(join(sandbox.folder, "..", "outside.zip"), join(sandbox.folder, "outside.zip"))

  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "show")
  await turnsEnded(chat)

  const kept = await vi.waitFor(() => {
    const names = new Set(
      [...JSON.stringify(chat.events).matchAll(/"name":"([^"]+\.(?:zip|png|txt))"/g)].map(
        (match) => match[1]
      )
    )
    expect(names).toEqual(new Set(["shots.zip", "Six Ready.png"]))
    return names
  }, PATIENCE)
  expect(kept.size).toBe(2)
  expect(readFileSync(join(sandbox.folder, "shots.zip"), "utf8")).toBe("original")
})
