use serde::Deserialize;

pub(crate) type Result<T> = std::result::Result<T, Problem>;

/// Only local copy and numeric status codes can reach the view. Neither the
/// server's descriptions nor a transport error (which can include a URL) can.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum Problem {
    #[error("Use an HTTPS Cloud address or a local development server.")]
    Origin,
    #[error(
        "That server doesn't look like a Codevisor Cloud instance. Check the URL and try again."
    )]
    Discovery,
    #[error("Couldn't reach Codevisor Cloud. Check your connection and try again.")]
    Network,
    #[error("The server sent an unexpected response. Try again in a moment.")]
    Response,
    #[error("The server rejected the request (HTTP {0}).")]
    Http(u16),
    #[error("Your sign-in has expired. Sign in again.")]
    Expired,
    #[error("Sign-in didn't complete because the server didn't return a session token.")]
    MissingToken,
    #[error(
        "Sign-in didn't complete. If you already have an account, sign in with that method and connect this provider in Account settings."
    )]
    SignIn,
    #[error(
        "Couldn't connect this account. It may already belong to another Codevisor account. Please try again."
    )]
    Link,
    #[error("Sign out and sign in again before deleting your Cloud account.")]
    RecentSignIn,
    #[error("Verify your email to finish creating your account.")]
    NotVerified,
    #[error("Couldn't send your code. Please try again.")]
    Delivery,
    #[error(
        "That code wasn't recognized. Run “codevisor auth login” on the machine again to get a new one."
    )]
    InvalidCode,
    #[error(
        "This code has expired. Run “codevisor auth login” on the machine again to get a new one."
    )]
    ExpiredCode,
    #[error(
        "This code was already used. If the machine isn't connected, run “codevisor auth login” on it again."
    )]
    Processed,
    #[error("This code is being approved by a different Codevisor account.")]
    Claimed,
    #[error(
        "Couldn't load this device's Cloud identity. Check access to your credential store and try again."
    )]
    Identity,
    #[error(
        "This version of Codevisor can't connect to this Cloud server. Update Codevisor and try again."
    )]
    Protocol,
    #[error("{0}")]
    Message(&'static str),
}

#[derive(Default, Deserialize)]
struct Failure {
    code: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
    message: Option<String>,
}

impl Problem {
    pub(crate) fn from_response(status: u16, body: &[u8], device: bool) -> Self {
        if status == 429 {
            return Self::Message("Too many attempts. Please wait a minute and try again.");
        }
        let failure = serde_json::from_slice::<Failure>(body).unwrap_or_default();
        if device
            && matches!(status, 400 | 403 | 404)
            && let Some(problem) = failure.device_problem()
        {
            return problem;
        }
        match failure.code.as_deref().unwrap_or_default() {
            "EMAIL_NOT_VERIFIED" => Self::NotVerified,
            "EMAIL_DELIVERY_FAILED" => Self::Delivery,
            "INVALID_EMAIL" => Self::Message("Enter a valid email address."),
            "INVALID_EMAIL_OR_PASSWORD" | "INVALID_PASSWORD" => {
                Self::Message("The email or password is incorrect.")
            }
            "USER_ALREADY_EXISTS" | "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" => {
                Self::Message("An account already uses this email. Sign in or reset your password.")
            }
            "INVALID_OTP" | "OTP_EXPIRED" | "VERIFICATION_CODE_NOT_FOUND" => {
                Self::Message("That code is incorrect or expired. Try again or request a new code.")
            }
            "TOO_MANY_ATTEMPTS" => {
                Self::Message("Too many incorrect attempts. Request a new code.")
            }
            "PASSWORD_TOO_SHORT" => Self::Message("Use at least 8 characters for your password."),
            "PASSWORD_TOO_LONG" => Self::Message("Use 128 characters or fewer for your password."),
            "SESSION_EXPIRED" => Self::RecentSignIn,
            _ if status == 401 => Self::Expired,
            _ => Self::Http(status),
        }
    }

    pub(crate) fn retryable(self) -> bool {
        matches!(self, Self::Network | Self::Http(408 | 500..=599))
    }
}

impl Failure {
    fn device_problem(&self) -> Option<Problem> {
        let description = self
            .error_description
            .as_ref()
            .or(self.message.as_ref())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        Some(match self.error.as_deref().unwrap_or_default() {
            "expired_token" => Problem::ExpiredCode,
            "access_denied" => Problem::Claimed,
            "device_code_already_processed" => Problem::Processed,
            _ if description.contains("already processed") => Problem::Processed,
            _ if description.contains("expired") => Problem::ExpiredCode,
            _ if description.contains("invalid user code") => Problem::InvalidCode,
            _ => return None,
        })
    }
}
