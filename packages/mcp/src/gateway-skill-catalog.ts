export const AUTOMATION_SKILLS = [
  {
    gate: "browser",
    name: "browser-use",
    summary:
      "Use when a task involves a website or browser tab: opening, reading, clicking, typing, or testing",
    composer: "Browse the web with Codevisor's browser"
  },
  {
    gate: "computer",
    name: "computer-use",
    summary:
      "Use when a desktop app must be operated or the screen recorded, such as a video of a fix",
    composer: "Operate desktop apps and record the screen"
  },
  {
    gate: "codevisor",
    name: "codevisor",
    summary: "Use when work needs other agents, workspaces, another machine, or the Codevisor app"
  },
  {
    gate: "codevisor",
    name: "codevisor-agents",
    summary:
      "Use when you want another agent's help, an agent per issue or PR, or to brief, answer, or manage agents",
    composer: "Start and coordinate other agents in Codevisor"
  },
  {
    gate: "codevisor",
    name: "codevisor-bots",
    summary:
      "Use when the user asks you to create, change, fork, archive, or delete a Codevisor bot, or view or edit its mascot"
  },
  {
    gate: "codevisor",
    name: "codevisor-machines",
    summary: "Use when work involves another of the user's machines, a new server, or a sandbox"
  },
  {
    gate: "codevisor",
    name: "codevisor-events",
    summary:
      "Use when asked to do something later (a reminder, check back in N minutes), on a schedule or cron, or on a plugin event"
  },
  {
    gate: "codevisor",
    name: "codevisor-plugins",
    summary:
      "Use when a task needs an outside service (Slack, Linear, Gmail…) or the user asks to find or connect a plugin"
  },
  {
    gate: "codevisor",
    name: "codevisor-clients",
    summary:
      "Use when the user wants something shown, opened, or laid out in their Codevisor window"
  },
  {
    gate: "feed",
    name: "codevisor-feed",
    summary:
      "Use when you finish or find something worth showing the user, or when a feed.post event arrives",
    composer: "Post an update to your Codevisor feed"
  },
  {
    gate: "iosDistribution",
    name: "codevisor-ios",
    summary: "Use to build and install or update native apps on a physical iPhone over the air"
  },
  {
    gate: "bot",
    name: "codevisor-messages",
    summary:
      "Use when you are a Codevisor bot, before replying to the user or when a codevisor-event arrives"
  }
] as const satisfies ReadonlyArray<{
  gate: "browser" | "computer" | "codevisor" | "bot" | "feed" | "iosDistribution"
  name: string
  summary: string
  composer?: string
}>

export type AutomationSkillName = (typeof AUTOMATION_SKILLS)[number]["name"]
