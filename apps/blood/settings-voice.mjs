import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { voiceEnabled } from "./settings-developer.mjs"

const path = "voice/settings"
const note =
  "Calls use OpenAI’s voice model and are billed by the minute. The key and selected voice sync across your machines."

function ensure(value) {
  if (!value) throw new Error("Couldn’t verify voice settings.")
}

function server(info) {
  const { id, machineId, kind, version, cloudDeviceId } = info
  ensure(
    kind === "local" &&
      validId(id) &&
      validId(machineId) &&
      typeof version === "string" &&
      version.trim()
  )
  return { id, machineId, kind, version, cloudDeviceId }
}

function text(value) {
  return (
    typeof value === "string" &&
    value.trim() &&
    value.length <= 200 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
}

function snapshot(payload) {
  const { voice, voices, hasApiKey } = payload
  ensure(typeof hasApiKey === "boolean" && Array.isArray(voices) && voices.length <= 64)
  const known = new Set()
  const options = voices.map(({ id, title, detail }) => {
    ensure(validId(id) && !known.has(id.toLowerCase()) && text(title) && text(detail))
    known.add(id.toLowerCase())
    return { id, title, detail }
  })
  ensure(options.some((option) => option.id === voice))
  return { voice, voices: options, hasApiKey }
}

export function voiceAudio(preview, id) {
  const { voice, audio } = preview
  ensure(voice === id && typeof audio === "string" && audio.length <= 960060)
  const data = Buffer.from(audio, "base64")
  ensure(
    data.length > 44 &&
      data.length <= 720044 &&
      data.length % 2 === 0 &&
      data.toString("base64") === audio
  )
  ensure(data.toString("latin1", 0, 4) === "RIFF" && data.readUInt32LE(4) === data.length - 8)
  ensure(data.toString("latin1", 8, 16) === "WAVEfmt " && data.readUInt32LE(16) === 16)
  ensure(
    data.readUInt16LE(20) === 1 && data.readUInt16LE(22) === 1 && data.readUInt32LE(24) === 24000
  )
  ensure(
    data.readUInt32LE(28) === 48000 && data.readUInt16LE(32) === 2 && data.readUInt16LE(34) === 16
  )
  ensure(data.toString("latin1", 36, 40) === "data" && data.readUInt32LE(40) === data.length - 44)
  return audio
}

export async function voicePanel(context) {
  const { get, write, secureFields } = context
  const owner = server(context.info)
  const editable = typeof write === "function"
  let current

  async function load() {
    ensure(await voiceEnabled(get))
    return snapshot(await get(path))
  }

  async function verify() {
    ensure(context.write === write && isDeepStrictEqual(server(context.info), owner))
    ensure(isDeepStrictEqual(server(await get("info")), owner))
  }

  async function claim(view) {
    ensure(editable && current === view)
    current = undefined
    await verify()
    ensure(isDeepStrictEqual(await load(), view))
    await verify()
  }

  async function change(view, body) {
    await claim(view)
    const expected = { ...view }
    if (body.voice !== undefined) expected.voice = body.voice
    else expected.hasApiKey = Boolean(body.apiKey)
    const receipt = snapshot(await write("PUT", path, body, 200))
    ensure(isDeepStrictEqual(receipt, expected))
    const fresh = await load()
    await verify()
    ensure(isDeepStrictEqual(fresh, expected))
    return render(fresh)
  }

  async function preview(view, voice) {
    await claim(view)
    const audio = voiceAudio(await write("POST", "voice/previews", { voice }, 201), voice)
    const fresh = await load()
    await verify()
    ensure(isDeepStrictEqual(fresh, view))
    return { ...render(fresh), voice_clip: audio }
  }

  function keyForm(view) {
    return {
      title: "OpenAI API Key",
      note,
      back: async () => render(await load()),
      fields: [
        { title: "API key", key: "key", placeholder: "Paste key", secret: true, required: true }
      ],
      actions: [
        {
          title: "Save",
          confirm: "Save this OpenAI API key and sync it with your other machines?",
          change: ({ key }) => {
            const apiKey = key.trim()
            ensure(apiKey && apiKey.length <= 4096 && !/[\s\p{C}]/u.test(apiKey))
            return change(view, { apiKey })
          }
        }
      ]
    }
  }

  function render(view) {
    current = view
    const keyActions = []
    if (editable && view.hasApiKey) {
      keyActions.push({
        title: "Remove",
        destructive: true,
        confirm:
          "Remove the saved API key from your machines? New calls and previews will be unavailable.",
        change: () => change(view, { apiKey: "" })
      })
    } else if (editable && secureFields) {
      keyActions.push({ title: "Add Key…", run: () => keyForm(view) })
    }
    const key = {
      title: "API key",
      value: view.hasApiKey ? "Saved" : "Not set",
      actions: keyActions
    }
    const rows = view.voices.map(({ id, title, detail }) => {
      const selected = view.voice === id
      const actions = []
      if (editable && !selected)
        actions.push({
          title: "Select",
          confirm: "Use " + title + " for voice calls on your machines?",
          change: () => change(view, { voice: id })
        })
      if (editable && view.hasApiKey && context.audioPlayback)
        actions.push({
          title: "Preview",
          confirm:
            "Play a sample of " +
            title +
            "? If no sample is cached, Codevisor will use your saved OpenAI key and charges may apply.",
          change: () => preview(view, id)
        })
      return { title, detail, value: selected ? "Selected" : "", actions }
    })
    return {
      title: "Voice",
      note: editable ? "" : "Read-only. Open in interactive mode to make changes.",
      groups: [
        { title: "OpenAI", rows: [key], note },
        { title: "Voice", rows }
      ]
    }
  }

  if (!(await voiceEnabled(get)))
    return {
      title: "Voice",
      note: "Turn on Voice in Developer settings to use this page.",
      groups: []
    }
  return render(snapshot(await get(path)))
}
