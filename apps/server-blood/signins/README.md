# signins

## Sign-in terminal reads

| Input state                   | Read                 | Next state and result                                                          |
| ----------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| Open with pending UTF-8 bytes | Waiting              | Keep pending bytes and return no text                                          |
| Open                          | Data with byte count | Decode whole characters, keep any partial suffix and update the displayed text |
| Open                          | Closed               | Drop the incomplete suffix and stop polling                                    |
| Closed                        | Listen again         | Remain closed without another read                                             |

Unix and Windows poll timeouts mean Waiting. Windows poll failure and Unix read failure mean Closed. An empty read means Closed. A negative native read count retains the existing retry behavior.
