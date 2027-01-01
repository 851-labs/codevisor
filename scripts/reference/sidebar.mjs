import { doneChat } from "./chat-scenes.mjs"
import { chatNamed, machines } from "./world.mjs"

const archivedTitles = ["Add an RSS feed to the blog", "Rotate the TLS certificates"]
const projectGroup = (title) => {
  const { project } = chatNamed(title)
  return "project:project|cloud:" + project.machine + "|" + project.id
}

const all = (state) => Object.fromEntries(machines.map(({ deviceId }) => [deviceId, state]))

export const sidebarTours = {
  "sidebar-sections": {
    preferences: { "sidebar.pinnedWorkspaces": [chatNamed(doneChat).workspaceId] },
    machines: all({ sections: true }),
    shots: {
      "sidebar-sections": [
        ["await", "Ideas"],
        ["await", "Later"]
      ]
    }
  },
  "chat-archived": {
    machines: all({ archivedTitles: [archivedTitles[0]] }),
    shots: {
      "chat-archived": [
        ["press", "Expand Archived"],
        ["press", archivedTitles[0]],
        ["await", "Retry"]
      ]
    }
  },
  "sidebar-archived": {
    machines: all({ archivedTitles }),
    shots: {
      "sidebar-archived": [
        ["press", "Expand Archived"],
        ["await", archivedTitles[1]],
        ["press", archivedTitles[0]]
      ]
    }
  },
  "sidebar-collapsed": {
    preferences: {
      "sidebar.grouping": "project",
      "sidebar.collapsedGroups": [projectGroup(doneChat), projectGroup(archivedTitles[0])]
    },
    shots: { "sidebar-collapsed": [["await", "Collapsed"]] }
  },
  "sidebar-hover": {
    preferences: { "sidebar.grouping": "project" },
    hoverTitles: [doneChat, "emojis"],
    shots: { "sidebar-hover": [["await", doneChat]] }
  }
}
