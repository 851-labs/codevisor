## Starting an agent's program

macOS can hold a program back for minutes or hours before its first instruction, while it checks the
file. So a start is only over when the program has said something, or is really gone:

| From     | Event                                       | Effect                                                      |
| -------- | ------------------------------------------- | ----------------------------------------------------------- |
| Nobody   | Start                                       | Launch it, and watch it for 60 seconds                      |
| Starting | Start of the same program                   | Wait for the one before. Refuse it when that takes too long |
| Starting | First output                                | Over. The next start may begin                              |
| Starting | 60 seconds without a word, though asked     | Refuse what was asked, and end it with everything below it  |
| Starting | The program is still there after that       | Nobody starts it again until it is gone                     |
| Starting | 60 seconds without a word, and nobody asked | Over. It had nothing to say                                 |

The server then leaves the agent alone for 1, 2, 5, 10, 15 and at last 30 minutes (`silence`), until it
answers or a person sends a message or asks for it again. Its sign-in and its last known models stay as
they were. The other machines read in `harness-readiness` that it is `blocked`, with `silentSince`.

## Stopping an agent

A program that hangs, or that somebody paused, neither answers nor ends. So every stop has one limit
(`agents/stopping.blood`): 10 seconds when a person stops or closes a chat, 2 seconds when the server
pauses for an update or ends.

| From     | Event                             | Effect                                                                        |
| -------- | --------------------------------- | ----------------------------------------------------------------------------- |
| Nobody   | Stop, pause or close              | Ask the agent in its own way, and begin the limit                             |
| Stopping | The agent is done                 | Over. It keeps running after Stop, where it can                               |
| Stopping | The limit passes                  | End it with everything below it (SIGKILL), and refuse what still waits        |
| Broken   | The stop comes back without reply | The turn ends as stopped and not as a crash. The next message starts it again |

An ACP agent says nothing to a cancel but the answer to its prompt, so Stop waits for that one. One that
can't load a chat again is left alone, as it would lose the chat. Chats of OpenCode share a server, and
one that hangs answers none of them, so it ends for all.

## Harness protocol selection

The launcher chooses once per client. Shares retain the selection. Only Codex filters thread history. Tagged sends add the JSON-RPC version to requests, notifications and answers.

| Launch           | Speech            | First ID | Outbound and inbound           | Reply path |
| ---------------- | ----------------- | -------- | ------------------------------ | ---------- |
| Sandbox          | JsonRpc           | 1        | Plain RPC                      | Direct     |
| ACP              | Acp               | 0        | Tagged RPC                     | Ordered    |
| Codex            | Codex             | 1        | Plain RPC                      | Direct     |
| Muse session     | MuseChat          | 1        | Tagged RPC                     | Ordered    |
| Other Muse call  | TaggedRpc         | 1        | Tagged RPC                     | Direct     |
| Upstream program | TaggedRpc         | 0        | Tagged RPC                     | Direct     |
| Pi               | PiCommands        | 1        | Command and response           | Ordered    |
| Claude           | ClaudeControl     | 1        | Control envelopes              | Direct     |
| Antigravity      | AntigravityEvents | 1        | RPC requests and event notices | Direct     |

| From      | Event                 | Effect                                                 |
| --------- | --------------------- | ------------------------------------------------------ |
| Connected | Ask                   | Allocate the next ID and encode in the selected speech |
| Connected | Direct reply          | Resolve the pending request immediately                |
| Connected | Ordered reply         | Queue alongside incoming events                        |
| Connected | End of direct stream  | Fail pending requests and deliver the end              |
| Connected | End of ordered stream | Deliver the end behind queued replies                  |
| Any       | Release               | Drop the client share. A new client selects afresh     |

## Harness exit handling

| Selection                | Trigger                         | Result                                                                              |
| ------------------------ | ------------------------------- | ----------------------------------------------------------------------------------- |
| Plain                    | End of output                   | Use the existing stderr diagnostic or the configured fallback                       |
| Process                  | Clean exit                      | Report an empty end message and refuse outstanding requests with the closed message |
| Process                  | Signal, nonzero or unknown exit | Include subject, exit details and stderr in the refusal                             |
| Filtered                 | End of output                   | Ignore known notices before choosing stderr or fallback                             |
| Coded                    | Known exit code                 | Prefer its explanation                                                              |
| Coded                    | Other exit                      | Use stderr or fallback                                                              |
| Plain, Filtered or Coded | Direct replies                  | Refuse pending requests at end of output                                            |
| Plain, Filtered or Coded | Ordered replies                 | Queue the end after earlier replies                                                 |
| Any                      | Hang up                         | Mark closed and refuse pending requests with the closed message                     |
| Filtered or Coded        | After pending requests settle   | Reword subsequent refusals using the gone message                                   |
| Plain or Process         | After pending requests settle   | Retain the original refusal                                                         |

## Pending request ownership

| From            | Event                             | To and effect                                                                       |
| --------------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| New             | Connect                           | Open with an empty list                                                             |
| Open            | Begin                             | Allocate ID and retain reply sink                                                   |
| Open            | Settle, forget or timeout         | Remove matching entry once and deliver or drop its sink                             |
| Open            | Output ended                      | Ended. Refuse all waiting requests with the exit reason and store the later refusal |
| Open            | Hang up                           | Closed. Refuse all waiting requests and store the later refusal                     |
| Ended           | Hang up                           | Closed, preserving the later refusal                                                |
| Ended or Closed | Begin                             | Allocate ID and immediately return the stored refusal                               |
| Ended or Closed | Late reply or repeated output end | Ignore                                                                              |
| Closed          | Hang up                           | No change                                                                           |
| Any             | Last reference released           | Release any remaining sinks                                                         |

Ended allows the transport to finish while refusing new requests. Closed also stops client input and output. CDP, companion and callbacks close directly.

## Filtering streamed thread history

| From        | Input                                                       | To and effect                                                      |
| ----------- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| Structure   | Ordinary object or array                                    | Push a level. Objects start at NextKey and arrays at Array         |
| Structure   | Quote at NextKey                                            | Key with empty bytes                                               |
| Key         | Backslash                                                   | EscapedKey. Keep key bytes up to the existing cap                  |
| EscapedKey  | One byte                                                    | Key. Include the literal byte                                      |
| Key         | Closing quote                                               | Structure. Keep the field name until the object comma              |
| Structure   | Other quote                                                 | Text                                                               |
| Text        | Backslash, then any byte                                    | EscapedText, then Text                                             |
| Text        | Closing quote                                               | Structure                                                          |
| Structure   | Opening array at result.thread.turns or params.thread.turns | Emit one empty array and enter Skipping at depth one               |
| Skipping    | Open or close outside text                                  | Increase or decrease depth. Return to Structure at the outer close |
| Skipping    | Quote                                                       | SkippedText carrying the depth                                     |
| SkippedText | Backslash, then any byte                                    | SkippedEscape, then SkippedText at the same depth                  |
| SkippedText | Closing quote                                               | Skipping at the same depth                                         |
| Structure   | Container close                                             | Pop the level                                                      |
| Any         | Chunk boundary                                              | Retain state and stack                                             |

Only the three skipping cases suppress output. All other bytes pass through unchanged.

## Attachment inclusion

| From                 | Input or use                       | Result                                                                       |
| -------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| Runner message       | Explicit inline omission           | Omitted, even if a conflicting block accompanies it                          |
| Runner message       | Complete inline MIME type and data | Embedded carrying the block                                                  |
| Runner message       | No block or missing fields         | PathOnly                                                                     |
| Omitted              | Path note                          | Include the existing size warning                                            |
| PathOnly or Embedded | Path note                          | No warning                                                                   |
| Embedded             | ACP                                | Include image MIME blocks when supported                                     |
| Embedded             | Claude                             | Include supported image or PDF media                                         |
| Embedded             | Muse or Pi                         | Include data for attachments classified as images                            |
| Any                  | OpenCode                           | Prefer a readable file. Otherwise use embedded data when available or a link |
| Any                  | Codex                              | Keep local image paths and file notes                                        |
| Any                  | Prompt released                    | Discard resolved data                                                        |

Classification is supplied separately. A PDF may be embedded and an image may be path only. The server resolves each request from the current file metadata. No schema change.

## Bug

A contradictory runner input could cause both a warning that data was left out and an embedded block. Honor explicit omission. Valid messages from the existing producer are unchanged. Added coverage for the contradiction and for incomplete blocks.

## Cancellable reply waits

| From                       | Event                          | Result                                                |
| -------------------------- | ------------------------------ | ----------------------------------------------------- |
| Companion request          | Start waiting                  | Unlimited                                             |
| Companion housekeeping     | Start waiting                  | Within 30 seconds                                     |
| Browser or harness request | Start waiting                  | Within the caller's supplied duration, including zero |
| Either                     | Reply or refusal               | Return value or propagate refusal                     |
| Either                     | Closed channel or cancellation | Forget the pending ID and return no reply             |
| Within                     | Deadline reached               | Forget the pending ID and return no reply             |
| Either                     | Poll interval expires          | Check cancellation and any deadline again             |

## Runner account callbacks

| From                    | Input                                             | To and effect                                                       |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------- |
| Stored account          | Profile kind                                      | Direct with Default or Managed profile, retaining existing fallback |
| Environment-only launch | Assemble variables                                | Direct with the original profile                                    |
| Direct                  | Enable OpenCode pre-turn check                    | BeforeTurn with the same profile                                    |
| Managed Codex           | OAuth selected                                    | OAuth with Managed profile                                          |
| Runner input            | Neither flag, beforeTurn only, oauth only or both | Direct, BeforeTurn, OAuth or Both respectively                      |
| Any                     | Encode                                            | Preserve profileKind, beforeTurn and oauth on the wire              |
| BeforeTurn or Both      | Start turn                                        | Invoke existing pre-turn check                                      |
| OAuth or Both           | Codex launch                                      | Use the existing OAuth callback path                                |
| Any Managed profile     | Claude launch                                     | Retain managed environment filtering                                |
| Any                     | Release                                           | Discard the launch configuration                                    |

The profile is preserved through every callback choice. Existing harness_accounts.profile_kind values and all schema and wire fields stay unchanged. Both is accepted for compatibility with external producers.
