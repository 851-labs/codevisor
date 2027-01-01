# oauth

## OAuth failure classification

| Input                                               | Cause               | Effect                                                                             |
| --------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| Invalid URL, discovery details or other local error | Other               | Keep message. Use existing offline refresh fallback                                |
| Provider error or malformed error response          | Protocol with code  | Classify transient and rejected errors by code. Preserve forgotten-client handling |
| Dynamic registration rejected                       | RegistrationRefused | Permit existing local fallback during relayed setup                                |
| Direct request failed before sending                | Unsent              | Report an unreachable provider. Refresh is unavailable                             |
| Other direct transport failure                      | Interrupted         | Report an unreachable provider. Use offline refresh fallback                       |
| Relay failure without HTTP status                   | RelayUnsent         | Refresh is unavailable. Do not classify the provider as unreachable                |
| Relay failure with HTTP status                      | Other               | Preserve the returned message                                                      |
