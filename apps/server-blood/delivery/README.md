## Tool call annotations

| From                         | Event                       | To and effect                                                                              |
| ---------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| Untracked                    | Recognized execute title    | Arguments for an explicit tool or Waiting for a host. Process the same payload immediately |
| Arguments or Indexed         | New settled argument digest | Indexed. Release the old mapping only if still owned. Claim a matching queued execution    |
| Indexed                      | Missing or unchanged digest | Stay indexed                                                                               |
| Waiting                      | Code arrives                | Running. Claim queued digests and annotate with the latest execution                       |
| Running                      | More code                   | Stay running without repeating adoption                                                    |
| Waiting or Running           | Completed or failed         | Finished. Keep existing annotations                                                        |
| Finished                     | Late input or status        | Remain finished                                                                            |
| Running                      | Skill                       | Annotate the newest running host. Ignore if none                                           |
| Indexed, Running or Finished | Known execution digest      | Update its owner's execution annotation                                                    |
| Any                          | Unknown execution digest    | Assign to the newest running host or queue by digest                                       |
| Any                          | Other updates               | Keep phase, refresh parent and metadata if supplied                                        |
| Any                          | Eviction or session end     | Remove call and its digest mappings                                                        |

Keep up to 64 calls and 16 queued executions per session. Expire queued executions after 30 seconds when queuing or claiming.
