import { existsSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { expect, it, vi } from "vitest"

import { PATIENCE, startMachine } from "./tool-machine.js"

const refuseWhatAgentSays = (file: string, chat: string) => {
  const database = new DatabaseSync(file, { timeout: 5_000 })
  database.exec(
    `create trigger refuses_agent before insert on transcript_entries
     when new.item_id in (select id from chat_items where session_id = '${chat}' and role = 'assistant')
     begin select raise(abort, 'refused for a test'); end`
  )
  return () => {
    database.exec("drop trigger refuses_agent")
    database.close()
  }
}

it("lets every other chat go on while one can't be saved, and then saves that one in order", async () => {
  const { services, newChat, ask, items } = await startMachine()
  const data = dirname(services.attachments.root)
  const waiting = () => {
    const folder = join(data, "late-events")
    return existsSync(folder) ? readdirSync(folder) : []
  }
  const answers = async (chat: string) =>
    (await items(chat)).flatMap(({ role, text }) => (role === "assistant" && text ? [text] : []))
  const hears = (chat: string, words: ReadonlyArray<string>) =>
    vi.waitFor(async () => {
      const said = (await answers(chat)).join("\n")
      const places = words.map((word) => said.indexOf(word))
      expect(places).not.toContain(-1)
      expect(places).toEqual(places.toSorted((left, right) => left - right))
    }, PATIENCE)
  const [held, other] = [await newChat("Held"), await newChat("Other")]
  await ask(held.id, "first")
  await hears(held.id, ["first"])
  const allow = refuseWhatAgentSays(join(data, "codevisor.sqlite"), held.id)

  await ask(held.id, "second")
  await vi.waitFor(() => expect(waiting()).toHaveLength(1), PATIENCE)
  await ask(other.id, "are you there?")
  await hears(other.id, ["are you there?"])
  expect((await answers(held.id)).join()).not.toContain("second")
  allow()

  await hears(held.id, ["first", "second"])
  await vi.waitFor(() => expect(waiting()).toEqual([]), PATIENCE)
}, 60_000)
