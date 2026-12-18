import { errorResult, jsonResult } from "@codevisor/plugin-kit"
import type { Tool } from "@modelcontextprotocol/server"
import { z } from "zod"

import manifest from "../server.json" with { type: "json" }
import { type Connect, errorMessage, type VaultClient } from "./account.js"
import { moveInput } from "./move.js"
import {
  createInput,
  createPassword,
  fieldId,
  fieldOf,
  InputError,
  summary,
  target,
  updateInput,
  updatePassword,
  vaultIdSchema
} from "./passwords.js"

const listInput = z.strictObject({
  vaultId: vaultIdSchema,
  query: z.string().trim().optional(),
  offset: z.int().nonnegative().optional().describe("Continue from nextOffset.")
})

const listItems = async (client: VaultClient, input: z.infer<typeof listInput>) => {
  const { vaultId, query, offset = 0 } = input
  const items = await client.items.list(vaultId)
  const needle = query?.toLowerCase() ?? ""
  const matches = items.filter((item) =>
    [item.title, ...item.websites.map((site) => site.url)].some((text) =>
      text.toLowerCase().includes(needle)
    )
  )
  const end = offset + pageSize
  return {
    items: matches.slice(offset, end).map(summary),
    nextOffset: end < matches.length ? end : undefined
  }
}

const pageSize = 50

const toolInput = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), z.json()),
  required: z.array(z.string()).default([]),
  additionalProperties: z.literal(false)
})

const tool = <T extends z.ZodObject>(
  schema: T,
  run: (client: VaultClient, args: z.output<T>) => Promise<unknown>
) => ({
  inputSchema: toolInput.parse(z.toJSONSchema(schema, { io: "input" })),
  call: async (open: Connect, token: string, args: unknown) => {
    const parsed = schema.safeParse(args)
    if (!parsed.success) {
      const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "arguments")
      return errorResult(`Check the following inputs: ${fields.join(", ")}.`)
    }
    const client = await open(token)
    return jsonResult(await run(client, parsed.data))
  }
})

const handlers = {
  list_vaults: tool(z.strictObject({}), async (client) => {
    const vaults = await client.vaults.list({ decryptDetails: true })
    return { vaults: vaults.map(({ id, title }) => ({ vaultId: id, title })) }
  }),
  create_vault: tool(
    z.strictObject({ title: z.string().trim().min(1), description: z.string().trim().optional() }),
    async (client, { title, description }) => {
      const vault = await client.vaults.create({ title, ...(description ? { description } : {}) })
      return { vaultId: vault.id, title: vault.title }
    }
  ),
  list_items: tool(listInput, listItems),
  inspect_item: tool(z.strictObject(target), async (client, { vaultId, itemId }) => {
    const item = await client.items.get(vaultId, itemId)
    return {
      ...summary(item),
      websites: item.websites.map(({ url }) => url),
      fields: item.fields.map(({ id, title, fieldType, sectionId }) => ({
        fieldId: id,
        title,
        fieldType,
        sectionId
      }))
    }
  }),
  read_field: tool(z.strictObject({ ...target, fieldId }), async (client, input) => {
    const item = await client.items.get(input.vaultId, input.itemId)
    const field = fieldOf(item, input.fieldId ?? "password")
    return { fieldId: field.id, value: field.value }
  }),
  create_password: tool(createInput, createPassword),
  update_password: tool(updateInput, updatePassword),
  move_item: tool(moveInput, async (client, input) => {
    if (input.vaultId === input.destinationVaultId)
      throw new InputError("Choose a different destination vault.")

    return client.move(input)
  }),
  delete_item: tool(
    z.strictObject({ ...target, confirm: z.literal(true) }),
    async (client, { vaultId, itemId }) => {
      await client.items.delete(vaultId, itemId)
      return { vaultId, itemId, deleted: true }
    }
  )
}

const byName = new Map(Object.entries(handlers))

export const tools: Tool[] = manifest._meta["dev.codevisor/plugin"].capabilities.tools.map(
  ({ name, description, effects }) => {
    const handler = byName.get(name)
    if (!handler) throw new Error(`Missing 1Password tool: ${name}`)

    return {
      name,
      description,
      inputSchema: handler.inputSchema,
      annotations: {
        readOnlyHint: effects === "read",
        destructiveHint: ["delete_item", "update_password", "move_item"].includes(name),
        openWorldHint: false
      }
    }
  }
)

export const runTool = async (
  open: Connect,
  token: string | undefined,
  name: string,
  args: unknown
) => {
  const handler = byName.get(name)
  if (!handler) return errorResult("Unknown 1Password tool.")
  if (!token)
    return errorResult(`Connect a service account in Settings › Plugins › ${manifest.title}.`)

  try {
    return await handler.call(open, token, args)
  } catch (error) {
    if (error instanceof InputError) return errorResult(error.message)
    return errorResult(
      errorMessage(
        error,
        "1Password couldn't complete the request. Check the IDs, token and vault permissions."
      )
    )
  }
}
