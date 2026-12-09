import type { Tool } from "@modelcontextprotocol/server"

import { gmailTools } from "./gmail-tool-catalog.js"

interface ToolChange {
  description?: string
  withoutProperties?: ReadonlyArray<string>
  properties?: Properties
  required?: Array<string>
}

const labelSettings = ["color", "labelListVisibility", "messageListVisibility"]

const toolChanges: Readonly<Record<string, ToolChange>> = {
  list_send_as: {
    description:
      "List the addresses this account can send from. With an app password that's only the account's own address; Gmail's send-as aliases aren't available."
  },
  update_draft: {
    description:
      "Change a draft. Fields you leave out keep their current values, attachments included. The draft gets a new draftId; use the one this returns."
  },
  create_label: {
    description:
      "Create a label. Use / in the name to nest it under an existing label, such as Clients/Acme. Colors and visibility can only be set in Gmail.",
    withoutProperties: labelSettings
  },
  update_label: {
    description:
      "Rename a label. Colors and visibility can only be changed in Gmail. System labels such as INBOX can't change.",
    withoutProperties: labelSettings,
    properties: { name: { type: "string", description: "New label name." } },
    required: ["label", "name"]
  },
  list_labels: {
    description:
      "List the mailbox's labels. Your own labels' ids are their names; Gmail's inbox categories aren't listed."
  }
}

const adapted = (tool: Tool, change: ToolChange | undefined): Tool => {
  if (change === undefined) return tool

  return {
    ...tool,
    description: change.description ?? tool.description,
    inputSchema: {
      ...tool.inputSchema,
      properties: properties(tool.inputSchema.properties ?? {}, change),
      ...(change.required === undefined ? {} : { required: change.required })
    }
  }
}

type Properties = NonNullable<Tool["inputSchema"]["properties"]>

const properties = (original: Properties, change: ToolChange): Properties => ({
  ...Object.fromEntries(
    Object.entries(original).filter(([key]) => !(change.withoutProperties ?? []).includes(key))
  ),
  ...change.properties
})

export const gmailImapTools: ReadonlyArray<Tool> = gmailTools.map((tool) =>
  adapted(tool, toolChanges[tool.name])
)
