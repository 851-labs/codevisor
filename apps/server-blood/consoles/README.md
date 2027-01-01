# Terminal consoles

## Console output batches

| From                   | Event                                                               | To and effect                                                       |
| ---------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| New screen or Empty    | No data                                                             | Empty                                                               |
| Empty                  | Nonempty output                                                     | Gathering with text and sequence                                    |
| Gathering or Scheduled | More output                                                         | Append text and keep latest sequence. Preserve an existing deadline |
| Gathering              | End of draw                                                         | Scheduled at current time plus pacing delay                         |
| Scheduled              | Deadline still ahead                                                | Wake at the same deadline                                           |
| Gathering or Scheduled | Batch exceeds high water, deadline reached or control frame arrives | Flush text before controls and become Empty                         |
| Any                    | Sent bytes exceed high water or backlog overflows                   | Stale. Discard remaining batch and wake                             |
| Stale                  | Next draw                                                           | Empty. Reconnect from last sent sequence or close on failure        |
