import type { Tool } from "@modelcontextprotocol/server"

export const maxSearchResults = 25

const readOnly = { readOnlyHint: true, openWorldHint: false }
const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
const relabels = { ...writes, idempotentHint: true }
const sends = { readOnlyHint: false, destructiveHint: false, openWorldHint: true }

const text = (description: string) => ({ type: "string", description })
const stringList = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description
})

const searchInput: Tool["inputSchema"] = {
  type: "object",
  properties: {
    query: text("Gmail search syntax, for example from:alice is:unread newer_than:2d."),
    maxResults: {
      type: "integer",
      minimum: 1,
      maximum: maxSearchResults,
      description: "Defaults to 10."
    },
    pageToken: text("nextPageToken from a previous search.")
  },
  required: ["query"]
}

const from = text(
  "Send-as address to send from, one of list_send_as. Leave it out to use the account's default address; replies default to the address the message was sent to."
)

const recipients = {
  from,
  to: text("Comma-separated recipients, such as Ana <ana@example.com>, bo@example.com."),
  cc: text("Comma-separated recipients."),
  bcc: text("Comma-separated recipients."),
  subject: text("Subject line.")
}

const confirm = {
  type: "boolean",
  description:
    "Set true only after showing the user the exact recipients, subject, body and attachments and getting their explicit approval to send."
}

const attachments = stringList(
  "Absolute paths of files on this machine to attach. Gmail allows 25 MB per email."
)

const removeAttachments = (description: string) => ({ removeAttachments: stringList(description) })

const targets = {
  messageIds: stringList("Gmail message ids."),
  threadIds: stringList("Gmail thread ids; changes every message in each thread.")
}

const labelSettings = {
  color: {
    type: "object",
    description:
      "Hex colors from Gmail's label palette, such as #fb4c2f on #ffffff. Gmail rejects colors outside it.",
    properties: {
      backgroundColor: text("Background hex color, such as #fb4c2f."),
      textColor: text("Text hex color, such as #ffffff.")
    },
    required: ["backgroundColor", "textColor"]
  },
  labelListVisibility: {
    type: "string",
    enum: ["labelShow", "labelShowIfUnread", "labelHide"],
    description: "Whether the label shows in Gmail's label list. Gmail's default is labelShow."
  },
  messageListVisibility: {
    type: "string",
    enum: ["show", "hide"],
    description: "Whether the label shows on messages in the message list. Gmail's default is show."
  }
}

const labelName = text("Label name or id, as in list_labels.")

const labelTargets = (name: string, description: string): Tool => ({
  name,
  description,
  inputSchema: { type: "object", properties: targets },
  annotations: relabels
})

export const gmailTools: ReadonlyArray<Tool> = [
  {
    name: "search_messages",
    description: "Search messages. Returns compact summaries with message and thread ids.",
    inputSchema: searchInput,
    annotations: readOnly
  },
  {
    name: "search_threads",
    description: "Search conversations. Returns one compact summary per thread.",
    inputSchema: searchInput,
    annotations: readOnly
  },
  {
    name: "read_message",
    description:
      "Read one message: headers, labels, plain-text body and attachments. The body includes quoted history.",
    inputSchema: {
      type: "object",
      properties: { messageId: text("Gmail message id.") },
      required: ["messageId"]
    },
    annotations: readOnly
  },
  {
    name: "read_thread",
    description:
      "Read a whole conversation, oldest first, with quoted history trimmed from each message.",
    inputSchema: {
      type: "object",
      properties: { threadId: text("Gmail thread id.") },
      required: ["threadId"]
    },
    annotations: readOnly
  },
  {
    name: "save_attachments",
    description:
      "Save a message's attachments as files on this machine. Returns each file's path, name, type and size.",
    inputSchema: {
      type: "object",
      properties: {
        messageId: text("Gmail message id."),
        attachmentIds: stringList(
          "Attachment ids or file names from the message. Leave out to save every attachment except inline images."
        )
      },
      required: ["messageId"]
    },
    annotations: readOnly
  },
  {
    name: "list_labels",
    description: "List the mailbox's labels with their ids and names.",
    inputSchema: { type: "object", properties: {} },
    annotations: readOnly
  },
  {
    name: "list_send_as",
    description:
      "List the addresses this account can send from: its own address and its Gmail send-as aliases. Pass one as from when writing.",
    inputSchema: { type: "object", properties: {} },
    annotations: readOnly
  },
  {
    name: "create_draft",
    description:
      "Create a draft without sending it. Pass inReplyToMessageId to draft a reply in that message's thread (recipients and subject default to the reply's), or forwardMessageId to draft a forward with its attachments.",
    inputSchema: {
      type: "object",
      properties: {
        ...recipients,
        body: text("Plain-text body. For a forward, the note above the forwarded message."),
        inReplyToMessageId: text("Gmail id of the message being answered."),
        replyAll: { type: "boolean", description: "With inReplyToMessageId, copy everyone." },
        forwardMessageId: text("Gmail id of the message being forwarded."),
        attachments,
        ...removeAttachments(
          "With forwardMessageId, ids or file names of the original's attachments to leave out."
        )
      },
      required: ["body"]
    },
    annotations: writes
  },
  {
    name: "update_draft",
    description:
      "Change a draft. Fields you leave out keep their current values, attachments included.",
    inputSchema: {
      type: "object",
      properties: {
        draftId: text("Draft id."),
        ...recipients,
        body: text("Plain-text body."),
        attachments: stringList("Absolute paths of files on this machine to add to the draft."),
        ...removeAttachments("Ids or file names of the draft's attachments to take off.")
      },
      required: ["draftId"]
    },
    annotations: { ...writes, idempotentHint: true }
  },
  {
    name: "send",
    description:
      "Send a new message, or an existing draft by draftId. Requires the user's explicit approval: confirm must be true.",
    inputSchema: {
      type: "object",
      properties: {
        draftId: text(
          "Send this draft instead of composing a new message. The draft keeps its own sender and attachments; change them with update_draft."
        ),
        ...recipients,
        body: text("Plain-text body."),
        attachments,
        confirm
      },
      required: ["confirm"]
    },
    annotations: sends
  },
  {
    name: "reply",
    description:
      "Send a reply in a message's thread, to its sender (or everyone with replyAll). Requires the user's explicit approval: confirm must be true.",
    inputSchema: {
      type: "object",
      properties: {
        messageId: text("Gmail id of the message being answered."),
        body: text("Plain-text body."),
        replyAll: { type: "boolean", description: "Copy everyone on the message." },
        from,
        cc: recipients.cc,
        attachments: stringList(
          "Absolute paths of files on this machine to attach. The original's attachments aren't included; use forward to pass them on."
        ),
        confirm
      },
      required: ["messageId", "body", "confirm"]
    },
    annotations: sends
  },
  {
    name: "forward",
    description:
      "Forward a message with its attachments. Requires the user's explicit approval: confirm must be true.",
    inputSchema: {
      type: "object",
      properties: {
        messageId: text("Gmail id of the message to forward."),
        ...recipients,
        subject: text("Subject line. Defaults to Fwd: and the original subject."),
        body: text("Plain-text note above the forwarded message."),
        attachments,
        ...removeAttachments("Ids or file names of the original's attachments to leave out."),
        confirm
      },
      required: ["messageId", "to", "confirm"]
    },
    annotations: sends
  },
  labelTargets("archive", "Archive messages or threads: remove them from the inbox."),
  {
    name: "modify_labels",
    description: "Add or remove labels by name or id on messages or threads.",
    inputSchema: {
      type: "object",
      properties: {
        ...targets,
        add: stringList("Label names or ids to add."),
        remove: stringList("Label names or ids to remove.")
      }
    },
    annotations: relabels
  },
  {
    name: "create_label",
    description:
      "Create a label. Use / in the name to nest it under an existing label, such as Clients/Acme.",
    inputSchema: {
      type: "object",
      properties: { name: text("Label name."), ...labelSettings },
      required: ["name"]
    },
    annotations: writes
  },
  {
    name: "update_label",
    description:
      "Rename a label, or change its color or visibility. Settings you leave out keep their current values. System labels such as INBOX can't change.",
    inputSchema: {
      type: "object",
      properties: { label: labelName, name: text("New label name."), ...labelSettings },
      required: ["label"]
    },
    annotations: relabels
  },
  {
    name: "delete_label",
    description:
      "Delete a label. Its messages stay in the mailbox and lose only that label. System labels can't be deleted.",
    inputSchema: { type: "object", properties: { label: labelName }, required: ["label"] },
    annotations: { ...relabels, destructiveHint: true }
  },
  labelTargets("mark_read", "Mark messages or threads as read."),
  labelTargets("mark_unread", "Mark messages or threads as unread.")
]
