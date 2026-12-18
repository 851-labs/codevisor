import { afterEach, expect, it, vi } from "vitest"

import { WindowsPreviews } from "./windows-previews.js"

const chat = "5ae9ba55-caa8-48f8-b8f9-f403b533312b"
const other = "0196d0bc-d635-70a6-8212-ecc56c627d48"
const editor = {
  id: 42,
  pid: 2304,
  started: "638750130091234567",
  name: "Editor",
  width: 700,
  height: 400
}

afterEach(() => vi.useRealTimers())

it("keeps the viewer through a resize and ends it when Windows reuses the same handles", () => {
  vi.useFakeTimers()
  const previews = new WindowsPreviews()
  previews.observe(chat.toUpperCase())?.(editor)
  previews.observe(other)?.(editor)
  const viewer = previews.current(chat)
  const otherViewer = previews.current(other)
  previews.observe(chat)?.({ ...editor, width: 950 })
  expect(previews.current(chat)?.window.width).toBe(950)
  expect(viewer?.signal.aborted).toBe(false)

  previews.observe(chat)?.({ ...editor, started: "638750130091234568" })
  expect(viewer?.signal.aborted).toBe(true)
  expect(otherViewer?.signal.aborted).toBe(false)
  previews.clear()
  expect(otherViewer?.signal.aborted).toBe(true)
})

it("expires each window after 30 seconds without action and extends an active viewer", () => {
  vi.useFakeTimers()
  const previews = new WindowsPreviews()
  previews.observe(chat)?.(editor)
  const viewer = previews.current(chat)
  vi.advanceTimersByTime(20_000)
  previews.observe(chat)?.(editor)
  vi.advanceTimersByTime(29_999)
  expect(viewer?.signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(viewer?.signal.aborted).toBe(true)
  expect(previews.current(chat)).toBeUndefined()
})

it("ignores late results across turns and invalid window identities", () => {
  const previews = new WindowsPreviews()
  const pending = previews.observe(chat)
  previews.end(chat)
  previews.observe(chat)?.({ ...editor, id: 44 })
  pending?.(editor)
  expect(previews.current(chat)?.window.id).toBe(44)
  previews.observe(chat)?.({ ...editor, started: Number(editor.started) })
  expect(previews.current(chat)).toBeUndefined()
})
