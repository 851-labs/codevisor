# Cloud account, sign-in and connected clients

## Left

- [x] (L) Stay signed in when the Swift app updates itself into this one, and when I restart.
- [x] (L) Sign in with GitHub or Apple in the browser and return to the app. Handle wrong, late, cancelled and duplicate answers.
- [x] (M) Sign in with email and password, create an account, type the code from the email and have it sent again.
- [x] (M) Set a new password with a code from the email when I forgot mine. Go back a step without losing what I typed.
- [x] (M) See Settings check my session, show who is signed in or offline, and let me sign in again after expiry.
- [x] (M) Sign out, and have this computer leave my account. Explain what stays here and which machines I lose access to.
- [x] (M) See the sign-ins of my account, add another one and try again when the list can’t be read. Linking must keep me in the same account.
- [x] (M) With Connected agents on, copy the MCP address, see which agents are connected and disconnect one after a question.
- [x] (S) Approve a device that asks to join. On a computer its link opens the page of Codevisor Cloud in the browser, as with the Swift app for the Mac. Only the iPhone app has a sheet for it. The cloud knows neither the name of the device nor where it asks from.
- [x] (S) Delete my cloud account for good after a clear question, and see that it is being deleted or why it wasn't.

## Identify the user

- Settings → Account. Show signed out, signing in, validating existing session, signed in and unavailable/offline. Offer GitHub, Apple and email where supported. Keep development login out of release. Browser handoff returns by app link. Handle cancellation, wrong or expired callback, failure and retry. Avoid starting concurrent sign-ins.
- Email supports existing account, create with password of at least eight characters, verify code and resend. Forgot password requests code, accepts code and new password, then returns to sign-in. Back changes stage. Keep input errors next to form and disable duplicate submissions. No global sign-in key.
- Connected Accounts loads linked identities, supports connecting another provider to the same account, and handles empty/error/retry. With Connected Agents enabled show MCP URL and copy, list connections, confirm disconnect. Handle device approval against the intended origin. Keep long identity lists scrollable.
- Sign Out clears the active session and remote reach. Confirm permanent Delete Cloud Account and show deleting/error state. Distinguish unlinking a client, deleting cloud account and deleting local app data.

## Persistence and service

Mac credentials use Keychain-backed storage. On Linux they are files that only this person can read, in `~/.codevisor/data/client/account` (`cloud/vault/files.blood`): not every desktop has a keyring, and one can ask for a password with each start. Account roster, identity and session validity refresh from cloud. Discard challenge and form state after completion. Use `/api/auth/get-session`, `/list-accounts`, `/apple/native/start` and `/complete`, `/one-time-token/{generate,verify}`, `/device` and `/delete-user` under `/api/auth`. Email suffixes `sign-in/email`, `sign-up/email`, `email-otp/{verify-email,send-verification-otp,request-password-reset,reset-password}`. Agents use `/api/connected-agents`. Observe URL callbacks, sign-in result and roster changes.

**Reconsider** A provider sign-in can either link or switch identity. Name the intended account before redirecting.

## Parity check

Sign out after registering a local machine. Explicit sign-out deregisters an app-managed machine. Expired sessions and externally managed registrations have different lifetimes. A second browser sign-in supersedes the first. A late callback can bring back the window without completing the newer attempt.

Related Swift tests include [CloudAccountSignOut](../../../packages/swift/CodevisorCloud/Tests/CodevisorCloudTests/CloudAccountSignOutTests.swift), [CloudEmailAuth](../../../packages/swift/CodevisorCloud/Tests/CodevisorCloudTests/CloudEmailAuthTests.swift), [BrowserSignIn](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/BrowserSignInTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Settings` — [CloudSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/CloudSettingsView.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [CloudAccountSections.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudAccountSections.swift), [CloudSignInMenu.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudSignInMenu.swift), [CloudEmailAuthSheet.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudEmailAuthSheet.swift), [CloudAuthenticationCoordinator.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudAuthenticationCoordinator.swift), [CloudConnectedAccountsSettings.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudConnectedAccountsSettings.swift), [CloudConnectedAgentsSettings.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudConnectedAgentsSettings.swift), [CloudAccountDeletionSection.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/CloudAccountDeletionSection.swift)
- `packages/swift/CodevisorCloud/Sources/CodevisorCloud` — [CloudEmailAuthModel.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudEmailAuthModel.swift), [CloudAuthDeeplink.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudAuthDeeplink.swift), [CloudAccountController+Authentication.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudAccountController+Authentication.swift), [CloudAccountClient+Email.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudAccountClient+Email.swift), [CloudAccountClient+Identity.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudAccountClient+Identity.swift), [CloudAccountClient+DeviceApproval.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudAccountClient+DeviceApproval.swift)
- `apps/macos/Codevisor` — [CloudAuthDeeplinkHandling.swift](../../../apps/macos/Codevisor/CloudAuthDeeplinkHandling.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac` — [MacCloudCredentials.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/MacCloudCredentials.swift)

[All areas](README.md)
