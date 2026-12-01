export interface MailHost {
  host: string
  port: number
  secure: boolean
}

export interface GmailHosts {
  imap: MailHost
  smtp: MailHost
}

export const gmailHosts: GmailHosts = {
  imap: { host: "imap.gmail.com", port: 993, secure: true },
  smtp: { host: "smtp.gmail.com", port: 465, secure: true }
}

export const gmailHostsFrom = (env: Record<string, string | undefined>): GmailHosts => ({
  imap: hostFrom(env.CODEVISOR_GMAIL_IMAP_URL, "imaps:") ?? gmailHosts.imap,
  smtp: hostFrom(env.CODEVISOR_GMAIL_SMTP_URL, "smtps:") ?? gmailHosts.smtp
})

const hostFrom = (value: string | undefined, secureProtocol: string): MailHost | undefined => {
  if (value === undefined || value === "") return undefined

  const url = new URL(value)
  return { host: url.hostname, port: Number(url.port), secure: url.protocol === secureProtocol }
}
