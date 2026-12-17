import {
  AutofillBehavior,
  type Item,
  ItemCategory,
  ItemFieldType,
  ItemState,
  VaultType
} from "@1password/sdk"
import { accountCheckRequest } from "@codevisor/plugin-kit"
import { anyResult, connectClient, toolText, withAccount } from "@codevisor/plugin-kit/test-support"
import { expect, it, onTestFinished, vi } from "vitest"

import type { VaultClient } from "./account.js"
import { createPasswordServer } from "./server.js"

const target = { vaultId: "work", itemId: "portal" }
const account = withAccount("one", { serviceAccountToken: "  ops_one  " })
const timestamp = new Date(0)
const vault = {
  id: "work",
  title: "Work",
  description: "private",
  vaultType: VaultType.UserCreated,
  activeItemCount: 1,
  contentVersion: 1,
  attributeVersion: 1,
  createdAt: timestamp,
  updatedAt: timestamp
}

const login: Item = {
  id: "portal",
  vaultId: "work",
  title: "Portal",
  category: ItemCategory.Login,
  fields: [
    { id: "username", title: "username", fieldType: ItemFieldType.Text, value: "me" },
    { id: "password", title: "password", fieldType: ItemFieldType.Concealed, value: "secret" },
    {
      id: "pin",
      title: "PIN",
      fieldType: ItemFieldType.Concealed,
      value: "4321",
      sectionId: "extra"
    }
  ],
  sections: [{ id: "extra", title: "Extra" }],
  tags: ["test"],
  notes: "private",
  files: [],
  websites: [
    { url: "https://example.org", label: "web", autofillBehavior: AutofillBehavior.Never }
  ],
  version: 7,
  createdAt: timestamp,
  updatedAt: timestamp
}

const setup = async () => {
  const items = {
    get: vi.fn(async () => structuredClone(login)),
    list: vi.fn(async () => [{ ...login, state: ItemState.Active }]),
    create: vi.fn<VaultClient["items"]["create"]>().mockResolvedValue(login),
    put: vi.fn(async (item: Item) => item),
    delete: vi.fn(async () => undefined)
  }
  const move = vi.fn<VaultClient["move"]>()
  const vaults = {
    create: vi.fn<VaultClient["vaults"]["create"]>(),
    list: vi.fn(async () => [vault, { ...vault, id: "two", title: "Two" }])
  }
  const open = vi.fn(async (_token: string) => ({ items, vaults, move }))
  const { client } = await connectClient(createPasswordServer(open))
  onTestFinished(() => client.close())
  return {
    open,
    items,
    move,
    vaults,
    check: () =>
      client.request({ method: accountCheckRequest.method, params: { _meta: account } }, anyResult),
    call: (name: string, args: Record<string, unknown> = {}, _meta = account) =>
      client.callTool({ name, arguments: args, _meta })
  }
}

it("validates vault access and uses only the selected account on each request", async () => {
  const { check, call, open } = await setup()
  await expect(check()).resolves.toEqual({ identity: "2 vaults · one" })
  const result = await call(
    "list_vaults",
    {},
    withAccount("two", { serviceAccountToken: "ops_two" })
  )
  expect(JSON.parse(toolText(result))).toEqual({
    vaults: [
      { vaultId: "work", title: "Work" },
      { vaultId: "two", title: "Two" }
    ]
  })
  expect((await call("list_vaults", {}, {})).isError).toBe(true)
  expect(open.mock.calls).toEqual([["ops_one"], ["ops_two"]])
})

it("connects a service account before its first vault and returns only the new vault ID and title", async () => {
  const { check, call, vaults } = await setup()
  vaults.list.mockResolvedValueOnce([])
  await expect(check()).resolves.toEqual({ identity: "0 vaults · one" })
  vaults.create.mockResolvedValueOnce(vault)
  const result = await call("create_vault", { title: " Work ", description: "private" })
  expect(vaults.create).toHaveBeenCalledWith({ title: "Work", description: "private" })
  expect(JSON.parse(toolText(result))).toEqual({ vaultId: "work", title: "Work" })
})

it("only moves a confirmed item to another vault and never deletes it separately", async () => {
  const { call, move, items } = await setup()
  const request = {
    vaultId: "a".repeat(26),
    itemId: "b".repeat(26),
    destinationVaultId: "c".repeat(26)
  }
  const confirmed = { ...request, confirm: true }
  for (const invalid of [
    request,
    { ...confirmed, destinationVaultId: request.vaultId },
    { ...confirmed, itemId: "--help" }
  ]) {
    expect((await call("move_item", invalid)).isError).toBe(true)
  }
  expect(move).not.toHaveBeenCalled()
  const moved = { moved: true, vaultId: request.destinationVaultId, itemId: "d".repeat(26) }
  move.mockResolvedValueOnce(moved).mockRejectedValueOnce(new Error("ops_one"))
  expect(JSON.parse(toolText(await call("move_item", confirmed)))).toEqual(moved)
  expect(move).toHaveBeenCalledWith(confirmed)
  const failure = await call("move_item", confirmed)
  expect(failure.isError).toBe(true)
  expect(toolText(failure)).not.toContain("ops_one")
  expect(items.delete).not.toHaveBeenCalled()
  expect(items.create).not.toHaveBeenCalled()
})

it("keeps rejected tokens and upstream errors out of account and tool responses", async () => {
  const { open, check, call } = await setup()
  open.mockRejectedValue(new Error("ops_one rejected"))
  const failed = check()
  await expect(failed).rejects.toMatchObject({
    code: -32602,
    data: { field: "serviceAccountToken" }
  })
  await expect(failed).rejects.not.toThrow("ops_one")
  const result = await call("read_field", target)
  expect(result.isError).toBe(true)
  expect(toolText(result)).not.toContain("ops_one")
})

it("finds logins by website without exposing values and reads only the requested field", async () => {
  const { call, items } = await setup()
  const found = await call("list_items", { vaultId: "work", query: "EXAMPLE" })
  expect(JSON.parse(toolText(found))).toEqual({
    items: [{ ...target, title: "Portal", category: "Login" }]
  })
  expect(items.get).not.toHaveBeenCalled()

  const inspected = toolText(await call("inspect_item", target))
  expect(inspected).toContain("pin")
  expect(inspected).not.toMatch(/secret|4321|private/)
  expect(JSON.parse(toolText(await call("read_field", target)))).toEqual({
    fieldId: "password",
    value: "secret"
  })
  const pin = await call("read_field", { ...target, fieldId: "pin" })
  expect(JSON.parse(toolText(pin))).toEqual({ fieldId: "pin", value: "4321" })
  expect(items.get).toHaveBeenCalledWith("work", "portal")
})

it("creates a login with exact password whitespace and can generate a standalone password", async () => {
  const { call, items } = await setup()
  const input = { vaultId: "work", title: "Portal" }
  const created = await call("create_password", {
    ...input,
    username: "me",
    password: " secret ",
    website: "https://example.org"
  })
  expect(toolText(created)).not.toContain("secret")
  expect(items.create).toHaveBeenCalledWith({
    ...input,
    category: ItemCategory.Login,
    fields: [login.fields[0], { ...login.fields[1], value: " secret " }],
    websites: [
      {
        url: "https://example.org",
        label: "website",
        autofillBehavior: AutofillBehavior.ExactDomain
      }
    ]
  })

  await call("create_password", input)
  expect(items.create.mock.calls[1]?.[0]).toMatchObject({
    category: ItemCategory.Password,
    fields: [{ id: "password", value: expect.stringMatching(/^.{24}$/) }]
  })
})

it("patches the chosen password without losing other fields, autofill settings or the version", async () => {
  const { call, items } = await setup()
  const changed = await call("update_password", {
    ...target,
    fieldId: "pin",
    password: "5678",
    username: "new",
    website: "https://new.example.org"
  })
  expect(toolText(changed)).not.toMatch(/secret|5678|private/)
  expect(items.put).toHaveBeenCalledWith({
    ...login,
    fields: [
      { ...login.fields[0], value: "new" },
      login.fields[1],
      { ...login.fields[2], value: "5678" }
    ],
    websites: [{ ...login.websites[0], url: "https://new.example.org" }]
  })
})

it("refuses invalid changes and requires approval to delete the selected item", async () => {
  const { call, items } = await setup()
  for (const fields of [
    {},
    { password: "" },
    { password: "hidden", fieldId: "username" },
    { password: "hidden", fieldId: "unknown" }
  ]) {
    const result = await call("update_password", { ...target, ...fields })
    expect(result.isError).toBe(true)
    expect(toolText(result)).not.toContain("hidden")
  }
  expect(items.put).not.toHaveBeenCalled()
  expect((await call("delete_item", target)).isError).toBe(true)
  expect(items.delete).not.toHaveBeenCalled()
  await call("delete_item", { ...target, confirm: true })
  expect(items.delete).toHaveBeenCalledWith("work", "portal")
})

it("can rotate the default password and name without overwriting other login fields", async () => {
  const { call, items } = await setup()
  await call("update_password", { ...target, title: "Renamed", password: "rotated" })
  expect(items.put).toHaveBeenCalledWith({
    ...login,
    title: "Renamed",
    fields: [login.fields[0], { ...login.fields[1], value: "rotated" }, login.fields[2]]
  })
})

it("returns the remaining search results after a full page", async () => {
  const { call, items } = await setup()
  const entries = Array.from({ length: 51 }, (_, index) => ({
    ...login,
    id: String(index),
    state: ItemState.Active
  }))
  items.list.mockResolvedValue(entries)
  const first = await call("list_items", { vaultId: "work" })
  expect(JSON.parse(toolText(first))).toMatchObject({ nextOffset: 50 })
  const last = await call("list_items", { vaultId: "work", offset: 50 })
  expect(JSON.parse(toolText(last))).toEqual({
    items: [{ ...target, itemId: "50", title: "Portal", category: "Login" }]
  })
})
