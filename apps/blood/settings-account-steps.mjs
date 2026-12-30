export const guides = new Map([
  [
    "dev.codevisor/1password",
    {
      name: "1Password",
      note: "Agents can read every password in the vaults you share with this service account.",
      steps: [
        {
          title: "Create a service account",
          detail:
            "In 1Password Developer Tools, create a service account named Codevisor. Choose only the vaults you need. Allow writing or vault creation only if needed."
        },
        {
          key: "serviceAccountToken",
          title: "Copy the service account token",
          detail: "Select Create Account and paste the token below. 1Password shows it only once."
        }
      ]
    }
  ],
  [
    "dev.codevisor/gmail-imap",
    {
      name: "Gmail",
      note: "Use a Google app password. Never enter your Google account password here.",
      steps: [
        {
          key: "email",
          title: "Choose your Gmail account",
          detail: "Use the same Google account for every step and enter its address below."
        },
        {
          title: "Turn on 2-Step Verification",
          detail: "Check 2-Step Verification in your Google Account security settings."
        },
        {
          title: "Create an app password",
          detail:
            "In App passwords, name the app Codevisor. Your Workspace administrator may restrict this option."
        },
        {
          key: "appPassword",
          title: "Copy the app password",
          detail: "Paste the 16 letters Google shows into the app password field."
        }
      ]
    }
  ],
  [
    "dev.codevisor/slack",
    {
      name: "Slack",
      cloud: true,
      note: "Agents can read and post as you. Create the Slack app in the workspace you want to connect.",
      steps: [
        {
          title: "Create a Slack app",
          detail: "Use the prepared settings, then install your Slack app to the workspace."
        },
        {
          key: "signingSecret",
          title: "Copy the signing secret",
          detail: "Find the 32-character secret in Basic Information › App Credentials."
        },
        {
          key: "userToken",
          title: "Copy the user token",
          detail: "In OAuth & Permissions › OAuth Tokens, choose the user token for the same app."
        }
      ]
    }
  ]
])

export class PluginAccountIssue extends Error {
  constructor(key) {
    super("Plugin account setup needs attention")
    this.key = key
  }
}
