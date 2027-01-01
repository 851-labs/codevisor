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
