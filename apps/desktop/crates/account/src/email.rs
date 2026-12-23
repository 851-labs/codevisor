use crate::{
    api::{Cloud, Reply, Token, send},
    error::{Problem, Result},
};
use serde_json::json;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    SignIn,
    SignUp,
    Verify { signup: bool },
    Forgot,
    Reset,
    Updated,
}
use Step::*;

impl Step {
    pub fn back(self) -> Option<Self> {
        match self {
            SignIn => None,
            Verify { signup: true } => Some(SignUp),
            Reset => Some(Forgot),
            _ => Some(SignIn),
        }
    }
    pub fn title(self) -> &'static str {
        match self {
            SignIn => "Sign In",
            SignUp => "Create Account",
            Verify { .. } => "Verify Email",
            Forgot | Reset => "Reset Password",
            Updated => "Password Updated",
        }
    }
    pub fn action(self) -> &'static str {
        match self {
            SignIn | Updated => "Sign In",
            SignUp => "Create",
            Verify { .. } => "Verify",
            Forgot => "Send",
            Reset => "Reset",
        }
    }
    pub fn code(self) -> bool {
        matches!(self, Verify { .. } | Reset)
    }
    pub fn password(self) -> bool {
        matches!(self, SignIn | SignUp | Reset)
    }
}

pub(crate) struct Fields {
    pub email: String,
    pub password: String,
    pub code: String,
}
pub(crate) fn normalize(email: &str) -> String {
    email.trim().to_lowercase()
}
pub(crate) fn digits(input: &str) -> String {
    input.chars().filter(char::is_ascii_digit).take(6).collect()
}

impl Fields {
    pub fn valid(&self, step: Step) -> bool {
        if step == Updated {
            return true;
        }
        let email = &self.email;
        let valid = email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && domain.contains('.') && !domain.contains('@')
        }) && !email.chars().any(char::is_whitespace)
            && email.graphemes(true).count() <= 254;
        if !valid {
            return false;
        }
        if step.code() && (self.code.len() != 6 || !self.code.bytes().all(|b| b.is_ascii_digit())) {
            return false;
        }
        match step {
            SignIn => !self.password.is_empty(),
            SignUp | Reset => (8..=128).contains(&self.password.graphemes(true).count()),
            _ => true,
        }
    }
    pub fn payload(&self, step: Step, resend: bool) -> Option<(&'static str, serde_json::Value)> {
        let email = &self.email;
        let password = &self.password;
        let otp = &self.code;
        Some(match (step, resend) {
            (SignIn, false) => ("sign-in/email", json!({ "email":email,"password":password})),
            (SignUp, false) => (
                "sign-up/email",
                json!({"email":email,"password":password,"name":email.split('@').next()?}),
            ),
            (Verify { .. }, false) => ("email-otp/verify-email", json!({"email":email,"otp":otp})),
            (Verify { .. }, true) => (
                "email-otp/send-verification-otp",
                json!({"email":email,"type":"email-verification"}),
            ),
            (Forgot, false) | (Reset, true) => {
                ("email-otp/request-password-reset", json!({"email":email}))
            }
            (Reset, false) => (
                "email-otp/reset-password",
                json!({"email":email,"otp":otp,"password":password}),
            ),
            _ => return None,
        })
    }
    async fn post(&self, cloud: &Cloud, step: Step, resend: bool) -> Result<Reply> {
        let (path, body) = self.payload(step, resend).ok_or(Problem::Response)?;
        send(cloud.post(&format!("/api/auth/{path}")).json(&body)).await
    }
    pub async fn submit(self, cloud: Cloud, step: Step, resend: bool) -> Result<Outcome> {
        let result = self.post(&cloud, step, resend).await;
        if step == SignIn && matches!(result, Err(Problem::NotVerified)) {
            let next = Verify { signup: false };
            let error = self.post(&cloud, next, true).await.err();
            return Ok(Outcome::Next(next, error));
        }
        Outcome::from_response(step, resend, result)
    }
}
impl Outcome {
    pub fn from_response(step: Step, resend: bool, result: Result<Reply>) -> Result<Self> {
        match (step, result) {
            (SignUp, Err(Problem::Delivery)) => Ok(Outcome::Next(
                Verify { signup: true },
                Some(Problem::Delivery),
            )),
            (_, Err(error)) => Err(error),
            (_, Ok(_)) if resend => Ok(Outcome::Resent),
            (SignIn | Verify { .. }, Ok(reply)) => Ok(Outcome::Session(reply.session()?)),
            (SignUp, Ok(_)) => Ok(Outcome::Next(Verify { signup: true }, None)),
            (Forgot, Ok(_)) => Ok(Outcome::Next(Reset, None)),
            (Reset, Ok(_)) => Ok(Outcome::Next(Updated, None)),
            _ => Err(Problem::Response),
        }
    }
}
pub(crate) enum Outcome {
    Session(Token),
    Next(Step, Option<Problem>),
    Resent,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalized_signup_uses_local_part_and_keeps_password_verbatim() {
        let fields = Fields {
            email: normalize(" Person@Example.org "),
            password: " pass  word ".into(),
            code: String::new(),
        };
        assert!(fields.valid(SignUp));
        assert_eq!(
            fields.payload(SignUp, false),
            Some((
                "sign-up/email",
                json!({"email":"person@example.org","password":" pass  word ","name":"person"})
            ))
        );
        assert_eq!(
            fields.payload(SignIn, false),
            Some((
                "sign-in/email",
                json!({"email":"person@example.org","password":" pass  word "})
            ))
        );
    }
    #[test]
    fn reset_and_verification_use_distinct_codes_and_resend_requests() {
        let fields = Fields {
            email: "a@b.co".into(),
            password: "password".into(),
            code: digits("０ 123-4567"),
        };
        assert!(fields.valid(Reset));
        let verify = Verify { signup: false };
        for (step, resend, path, body) in [
            (
                verify,
                false,
                "email-otp/verify-email",
                json!({"email":"a@b.co","otp":"123456"}),
            ),
            (
                verify,
                true,
                "email-otp/send-verification-otp",
                json!({"email":"a@b.co","type":"email-verification"}),
            ),
            (
                Forgot,
                false,
                "email-otp/request-password-reset",
                json!({"email":"a@b.co"}),
            ),
            (
                Reset,
                true,
                "email-otp/request-password-reset",
                json!({"email":"a@b.co"}),
            ),
            (
                Reset,
                false,
                "email-otp/reset-password",
                json!({"email":"a@b.co","otp":"123456","password":"password"}),
            ),
        ] {
            assert_eq!(fields.payload(step, resend), Some((path, body)));
        }
    }
    #[test]
    fn login_allows_short_existing_password_but_creation_enforces_grapheme_limits() {
        let mut f = Fields {
            email: "a@b.co".into(),
            password: "👨‍👦".repeat(7),
            code: "12345".into(),
        };
        assert!(f.valid(SignIn));
        assert!(!f.valid(SignUp));
        f.password.push('x');
        assert!(f.valid(SignUp));
        assert!(!f.valid(Reset));
        f.password = "x".repeat(129);
        assert!(!f.valid(SignUp));
        for email in ["x@y", "a@b@c.d", "@a.b", "a b@c.d"] {
            f.email = email.into();
            assert!(!f.valid(SignIn))
        }
    }
}
