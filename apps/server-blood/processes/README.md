# processes

## Child output

| State                       | Input                  | Next state and effect                                                                 |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------- |
| Pipes                       | Follow                 | Following owns the pipes. Watch both streams and the exit descriptor                  |
| Windows                     | Follow                 | Following owns the message channel until it closes                                    |
| Watching                    | Readable stream or EOF | Keep watching. Deliver stdout, bound stderr, close either stream independently on EOF |
| Watching                    | Exit notification      | Draining. Still consume readable data from the same poll                              |
| Draining                    | Stream activity        | Drain both pipes without waiting for another process to close an inherited descriptor |
| Draining                    | Neither stream ready   | Return the stderr tail and restore the pipe owner                                     |
| Following a Windows channel | Channel closes         | Return the stderr tail and restore the channel owner                                  |
| Pipes or Windows            | Release                | Close only the resources held by the selected case                                    |

The exclusive follow call temporarily takes ownership of the source. Only the platform poll call interprets negative descriptors and the indefinite timeout.
