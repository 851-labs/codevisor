import { dirname } from "node:path"

import { openBrowserPane } from "./stand-in-browser-pane.js"
import { openThrowawayChrome, servePages } from "./throwaway-chrome.js"
import { type Answer, startMachine } from "./tool-machine.js"

const TOOLS =
  "const use = (name, args) => machines.current.tools[`browser.${name}`](args ?? {}); const js = (code) => use('js', { code });"

export const BUILTIN = `await use("use_backend", { backend: "builtin" });`

export const textOf = (answer: Answer): string =>
  answer.content.map(({ text }) => text ?? "").join("\n")

export const openMachine = async () => {
  const machine = await startMachine()
  const chat = (await machine.newChat("Check the shop")).id
  const opened = await machine.toolsOf(chat)
  const tools = {
    execute: (code: string) => opened.execute(`${TOOLS}${code}`),
    result: async (code: string) => (await opened.result(`${TOOLS}${code}`)).result
  }
  return { ...machine, data: dirname(machine.services.attachments.root), chat, tools }
}

export const openShop = async (pages: Readonly<Record<string, string>>) => {
  const machine = await openMachine()
  const pane = await openBrowserPane(machine.server.url, await openThrowawayChrome())
  const site = await servePages(pages)
  return { ...machine, pane, site }
}
