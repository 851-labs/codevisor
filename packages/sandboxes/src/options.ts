import {
  cappedFields,
  readFields,
  type SandboxFieldMaximums,
  type SandboxFieldValues
} from "./fields.js"
import type { SandboxProviderDefinition, SandboxProfileLimits } from "./provider.js"

export const readProfileOptions = (
  definition: SandboxProviderDefinition,
  raw: Readonly<Record<string, unknown>>,
  maximums: SandboxFieldMaximums = {},
  choices?: SandboxProfileLimits["choices"]
): SandboxFieldValues => {
  const fields = definition.profileFields.map((field) => {
    const offered = choices?.[field.key]
    return offered ? { ...field, choices: offered } : field
  })
  return readFields(cappedFields(fields, maximums), raw)
}

export const readAccountValues = (
  definition: SandboxProviderDefinition,
  raw: Readonly<Record<string, unknown>>
): SandboxFieldValues => readFields(definition.accountFields, raw)
