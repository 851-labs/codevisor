# tabs

## Site visit

| State              | Input                     | Next state and effect                                                                                           |
| ------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Idle or Remembered | Begin a web visit         | Visiting with origin and Pending result. Watch saved origins and the current one                                |
| Visiting           | Untrusted certificate     | Remember the latest certificate error unless sign-in was refused                                                |
| Visiting           | Sign-in refused           | SignInRefused takes precedence until the visit ends                                                             |
| Visiting           | Read result               | A refused sign-in always reports failure. A certificate error replaces a navigation error only if there was one |
| Visiting           | End with saved origins    | Remembered. Continue watching those origins                                                                     |
| Visiting           | End without saved origins | Idle. Disable interception                                                                                      |
| Any                | Target detaches           | Drop the session record                                                                                         |

Direct visits skip observation. A new web visit clears prior errors. The rules for answering browser challenges and trusting hosts are unchanged.
