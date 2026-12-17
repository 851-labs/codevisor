import {
  AutofillBehavior,
  type Item,
  ItemCategory,
  type ItemField,
  ItemFieldType,
  Secrets,
  type Website
} from "@1password/sdk"
import { z } from "zod"

import type { VaultClient } from "./account.js"

export const vaultIdSchema = z.string().trim().min(1).describe("ID from list_vaults.")
export const target = {
  vaultId: vaultIdSchema,
  itemId: z.string().trim().min(1).describe("ID from list_items.")
}
export const fieldId = z
  .string()
  .min(1)
  .describe("Field ID from inspect_item. Defaults to password.")
  .optional()

const properties = {
  title: z.string().trim().min(1),
  username: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
  website: z.httpUrl().describe("Primary website. Other websites stay unchanged.").optional()
}
export const createInput = z.strictObject({ vaultId: vaultIdSchema, ...properties })
export const updateInput = z.strictObject({
  ...target,
  ...properties,
  title: properties.title.optional(),
  fieldId
})

export class InputError extends Error {}

export const summary = ({
  id,
  title,
  vaultId,
  category
}: Pick<Item, "id" | "title" | "vaultId" | "category">) => ({
  itemId: id,
  title,
  vaultId,
  category
})

export const createPassword = async (client: VaultClient, input: z.infer<typeof createInput>) => {
  const { vaultId, title, username, password, website } = input
  const fields = [passwordField(password ?? generatePassword())]
  if (username !== undefined) fields.unshift(usernameField(username))

  const item = await client.items.create({
    vaultId,
    title,
    category: username === undefined ? ItemCategory.Password : ItemCategory.Login,
    fields,
    websites: website === undefined ? [] : [loginWebsite(website)]
  })
  return summary(item)
}

export const updatePassword = async (client: VaultClient, input: z.infer<typeof updateInput>) => {
  const { vaultId, itemId, title, password, username, website } = input
  if (!title && !password && !username && !website)
    throw new InputError("Provide a change to save.")
  if (input.fieldId && !password) throw new InputError("Provide a password for that field.")

  const item = await client.items.get(vaultId, itemId)
  if (title !== undefined) item.title = title
  if (password !== undefined) changePassword(item, input.fieldId ?? "password", password)
  if (username !== undefined) changeUsername(item, username)
  if (website !== undefined) changeWebsite(item, website)

  return summary(await client.items.put(item))
}

export const fieldOf = (item: Item, id: string) => {
  const matches = item.fields.filter((field) => field.id === id)
  const field = matches[0]
  if (!field || matches.length !== 1)
    throw new InputError("Choose a unique field ID from inspect_item.")
  return field
}

const changePassword = (item: Item, id: string, value: string) => {
  const field = fieldOf(item, id)
  if (field.fieldType !== ItemFieldType.Concealed)
    throw new InputError("Choose a concealed password field.")
  field.value = value
}

const changeUsername = (item: Item, value: string) => {
  if (item.category !== ItemCategory.Login)
    throw new InputError("Only Login items support username changes.")

  const username = item.fields.find((field) => field.id === "username")
  if (username) username.value = value
  else item.fields.push(usernameField(value))
}

const changeWebsite = (item: Item, url: string) => {
  if (item.category !== ItemCategory.Login && item.category !== ItemCategory.Password)
    throw new InputError("Only Login and Password items support websites.")

  const first = item.websites[0]
  if (first) first.url = url
  else item.websites.push(loginWebsite(url))
}

const usernameField = (value: string): ItemField => ({
  id: "username",
  title: "username",
  fieldType: ItemFieldType.Text,
  value
})

const passwordField = (value: string): ItemField => ({
  id: "password",
  title: "password",
  fieldType: ItemFieldType.Concealed,
  value
})

const loginWebsite = (url: string): Website => ({
  url,
  label: "website",
  autofillBehavior: AutofillBehavior.ExactDomain
})

const generatePassword = () =>
  Secrets.generatePassword({
    type: "Random",
    parameters: { length: 24, includeDigits: true, includeSymbols: true }
  }).password
