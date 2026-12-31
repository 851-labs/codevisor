export interface FeedGate {
  readonly enabled: () => Promise<boolean>
}

export const feedEnabled = async (feed: FeedGate | undefined): Promise<boolean> =>
  (await feed?.enabled()) === true

export const assertFeedAvailable = async (
  feed: FeedGate | undefined,
  runsHere: boolean
): Promise<void> => {
  if (!runsHere) throw new Error("The feed is for Codevisor chats, on the machine they run on.")
  if (!(await feedEnabled(feed))) throw new Error("The feed is turned off.")
}
