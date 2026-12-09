import { emptyArguments, type EventType } from "@codevisor/plugin-kit"

export const messageReceivedEvent = "message.received"

const stringList = { type: "array", items: { type: "string" } }

const attachmentList = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      filename: { type: "string" },
      mimeType: { type: "string" },
      size: { type: "integer" }
    },
    required: ["id", "filename", "mimeType", "size"]
  }
}

export const gmailEventTypes: ReadonlyArray<EventType> = [
  {
    name: messageReceivedEvent,
    title: "New email",
    description: "A new message arrived in the inbox. Mail you sent yourself is skipped.",
    delivery: ["push"],
    inputSchema: emptyArguments,
    payloadSchema: {
      type: "object",
      properties: {
        messageId: { type: "string" },
        threadId: { type: "string" },
        from: {
          type: "object",
          properties: { email: { type: "string" }, name: { type: "string" } },
          required: ["email", "name"]
        },
        to: stringList,
        cc: stringList,
        subject: { type: "string" },
        snippet: { type: "string" },
        labels: stringList,
        attachments: attachmentList,
        receivedAt: { type: "string", format: "date-time" }
      },
      required: [
        "messageId",
        "threadId",
        "from",
        "to",
        "cc",
        "subject",
        "snippet",
        "labels",
        "attachments",
        "receivedAt"
      ]
    }
  }
]
