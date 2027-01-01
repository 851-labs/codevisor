## Cursor subagent tasks

| From                          | Input                              | To and effect                                                                                         |
| ----------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Unknown call                  | Task tool input                    | Standalone with learned description, prompt and kind                                                  |
| Unknown call                  | Spawn naming this parent and call  | Announced, remember child route                                                                       |
| Announced                     | First tool event                   | Streaming with its input                                                                              |
| Standalone                    | Spawn                              | Streaming with existing input                                                                         |
| Standalone or Streaming       | More tool events                   | Keep phase, merge supplied metadata                                                                   |
| Announced or Streaming        | Repeated spawn                     | Keep phase and update the child route                                                                 |
| Streaming                     | Background tool reports completion | Suppress that completion, the child owns the outcome                                                  |
| Standalone or foreground task | Tool reports completion            | Forward completion                                                                                    |
| Known child                   | Child terminal report              | Forward completed, cancelled or failed. Disconnection maps to failure. Keep the route for late events |
| Any                           | Task metadata notification         | Build an update without changing the saved input                                                      |

Nested calls stay rooted at the original session. Non-task tools without a known call pass through. Unknown children, incomplete announcements and nonterminal child status updates produce no event.

## Cursor turn input

| From                  | Input                                | To and effect                                                                                                                        |
| --------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| New turn              | User chunk or unsolicited activity   | Open with a fresh turn number                                                                                                        |
| Any                   | Prompt or retry                      | Echo, retaining pending text across the retry pause                                                                                  |
| Echo                  | User chunk                           | Ignore echoed input                                                                                                                  |
| Echo                  | First other update or end of attempt | Restore Open, Prefix or Error before handling the event                                                                              |
| Open, Prefix or Error | Agent text                           | Combine with buffered text. Hold a possible error as Prefix or a recognized one as Error. Otherwise emit the text and return to Open |
| Prefix                | Non-text update                      | Emit buffered text, return to Open, then process update                                                                              |
| Error                 | Non-text update                      | Keep the error and process the update                                                                                                |
| Open or Prefix        | End of attempt                       | Return output, releasing remaining text                                                                                              |
| Error                 | End of attempt                       | Return failure without emitting error text. Clear input before retry or stop                                                         |
| Outside Echo          | User chunk                           | Complete the previous turn and start a fresh turn                                                                                    |
| Any                   | Complete or drop                     | Completion flushes text and final phase correction. Drop discards pending text. Both remove the turn                                 |

The existing message flow still assigns IDs, demotes text to commentary on tool calls and marks final text. A cancelled attempt drops the turn. Retriable errors allow up to three further attempts.
