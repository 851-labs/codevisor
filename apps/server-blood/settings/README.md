# settings

## Browser cookie entries

| State                          | Input                             | Next state                                                              |
| ------------------------------ | --------------------------------- | ----------------------------------------------------------------------- |
| Absent                         | Matching initial revision of zero | Deleted for a removal, Session without expiry or Persistent with expiry |
| Session, Persistent or Deleted | Same value or stale revision      | No change                                                               |
| Session, Persistent or Deleted | Changed value at current revision | Deleted, Session or Persistent according to the new value               |
| Persistent                     | Expiry at or before exchange time | Deleted before applying incoming changes                                |
| Session or Deleted             | Time passes                       | No change                                                               |

Each accepted change increments the jar revision and stamps the entry. Deleted entries keep their revision. A missing or invalid expected revision rejects the transaction.
