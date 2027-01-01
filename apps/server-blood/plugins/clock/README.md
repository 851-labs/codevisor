# plugins/clock

## Clock subscriptions

Each worker poll decodes the stored arguments and cursor once. Delivery precedes saving the cursor. The next poll uses the saved cursor, so a failed save does not silently advance the schedule.

| State                                           | Enter                                                                 | Poll and transition                                                                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Waiting with due time                           | Single reminder with no readable cursor                               | Stay until due. After successful delivery and cursor save, become Fired                                                                       |
| Fired with due time                             | Single reminder with a readable cursor                                | No further delivery. Keep the existing wake time if the clock rolls back                                                                      |
| Recurring with expression, zone and lower bound | Valid recurring schedule                                              | Start at the later of creation and the last firing. Emit the latest due occurrence with missed count, advance the cursor and remain Recurring |
| Invalid                                         | Missing single due time, invalid expression or unknown recurring zone | Do not fire. Recheck after the maximum wait                                                                                                   |
