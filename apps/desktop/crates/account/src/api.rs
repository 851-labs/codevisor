mod device;

pub(crate) use device::DeviceGrant;

use crate::{
    error::{Problem, Result},
    links::{Origin, valid_token},
    roster::Roster,
};
use reqwest::{Client, RequestBuilder, header::HeaderValue};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Provider {
    GitHub,
    Apple,
    Email,
    Dev,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Discovery {
    service: String,
    protocols: Option<Vec<u32>>,
    auth_providers: Option<Vec<String>>,
    endpoints: Option<Endpoints>,
}
#[derive(Deserialize)]
struct Endpoints {
    api: String,
    realtime: String,
}

#[derive(Clone)]
pub(crate) struct Cloud {
    http: Client,
    pub origin: Origin,
    pub api: Origin,
    pub realtime: Origin,
    pub providers: Vec<Provider>,
}

pub struct SessionIdentity(std::sync::Weak<Zeroizing<String>>);

impl SessionIdentity {
    pub(crate) fn matches(&self, token: &Token) -> bool {
        self.0.ptr_eq(&Arc::downgrade(&token.0))
    }
}

#[derive(Clone)]
pub(crate) struct Token(Arc<Zeroizing<String>>);
impl Token {
    pub fn new(value: String) -> Result<Self> {
        let value = Zeroizing::new(value);
        if !valid_token(&value) {
            return Err(Problem::MissingToken);
        }
        Ok(Self(Arc::new(value)))
    }
    pub fn value(&self) -> &str {
        &self.0
    }
    pub fn identity(&self) -> SessionIdentity {
        SessionIdentity(Arc::downgrade(&self.0))
    }
    pub fn same_instance(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
    pub fn auth(&self, r: RequestBuilder) -> RequestBuilder {
        r.bearer_auth(self.value())
    }
}

#[derive(Deserialize)]
pub(crate) struct Agents {
    pub apps: Vec<Agent>,
    #[serde(rename = "mcpUrl")]
    pub mcp_url: Option<String>,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Agent {
    pub client_id: String,
    pub name: String,
    pub connected_at: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct User {
    pub id: String,
    pub email: Option<String>,
}
#[derive(Deserialize)]
struct SessionBody {
    user: User,
}
#[derive(Deserialize)]
struct MachineList {
    machines: Roster,
}

impl Cloud {
    pub async fn discover(origin: Origin) -> Result<Self> {
        let mut builder = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(30));
        if origin.is_local() {
            builder = builder.no_proxy();
        }
        let http = builder.build().map_err(|_| Problem::Network)?;
        let response = send(http.get(origin.url("/.well-known/codevisor"))).await?;
        Self::from_info(
            http,
            origin,
            response.decode().map_err(|_| Problem::Discovery)?,
        )
    }

    fn from_info(http: Client, origin: Origin, info: Discovery) -> Result<Self> {
        if info.service != "codevisor-cloud" {
            return Err(Problem::Discovery);
        }
        if info.protocols.is_some_and(|p| !p.contains(&2)) {
            return Err(Problem::Protocol);
        }
        let (api, realtime) = match info.endpoints {
            Some(e) => (origin.endpoint(&e.api)?, origin.endpoint(&e.realtime)?),
            None => (origin.clone(), origin.clone()),
        };
        let offered = info.auth_providers.unwrap_or_else(|| vec!["github".into()]);
        let providers = [
            ("github", Provider::GitHub),
            ("apple", Provider::Apple),
            ("email", Provider::Email),
            ("dev", Provider::Dev),
        ]
        .into_iter()
        .filter_map(|(name, p)| offered.iter().any(|v| v == name).then_some(p))
        .collect();
        Ok(Self {
            http,
            origin,
            api,
            realtime,
            providers,
        })
    }

    pub fn post(&self, path: &str) -> RequestBuilder {
        self.http.post(self.api.url(path))
    }
    pub fn get(&self, path: &str, token: &Token) -> RequestBuilder {
        token.auth(self.http.get(self.api.url(path)))
    }

    pub async fn verify_link(&self, ott: String, owner: &Token) -> Result<()> {
        let reply = send(
            self.post("/api/auth/one-time-token/verify")
                .json(&json!({"token":ott})),
        )
        .await?;
        reply.confirm_session(owner)
    }

    pub async fn link_token(&self, token: &Token) -> Result<Token> {
        send(self.get("/api/auth/one-time-token/generate", token))
            .await?
            .body_token()
    }

    pub async fn user(&self, token: &Token) -> Result<User> {
        send(self.get("/api/auth/get-session", token)).await?.user()
    }

    pub async fn machines(&self, token: &Token) -> Result<Roster> {
        let roster: MachineList = send(self.get("/api/machines", token)).await?.decode()?;
        Ok(roster.machines)
    }

    pub async fn linked(&self, token: &Token) -> Result<Vec<Provider>> {
        #[derive(Deserialize)]
        struct Linked {
            #[serde(rename = "providerId")]
            id: String,
        }
        let list: Vec<Linked> = send(self.get("/api/auth/list-accounts", token))
            .await?
            .decode()?;
        Ok([
            ("github", Provider::GitHub),
            ("apple", Provider::Apple),
            ("credential", Provider::Email),
        ]
        .into_iter()
        .filter_map(|(name, p)| list.iter().any(|a| a.id == name).then_some(p))
        .collect())
    }
    pub async fn agents(&self, token: &Token) -> Result<Agents> {
        send(self.get("/api/connected-agents", token))
            .await?
            .decode()
    }
    pub async fn disconnect_agent(&self, id: &str, token: &Token) -> Result<()> {
        if matches!(id, "" | "." | "..") {
            return Err(Problem::Response);
        }
        let path = format!("/api/connected-agents/{}", desktop_core::segment(id));
        send(token.auth(self.http.delete(self.api.url(&path)))).await?;
        Ok(())
    }
    pub async fn delete_account(&self, token: &Token) -> Result<()> {
        send(
            token
                .auth(self.post("/api/auth/delete-user"))
                .json(&json!({})),
        )
        .await?;
        Ok(())
    }
}

pub(crate) struct Reply {
    header: Option<HeaderValue>,
    body: Zeroizing<Vec<u8>>,
}
impl Reply {
    pub fn decode<T: DeserializeOwned>(&self) -> Result<T> {
        serde_json::from_slice(&self.body).map_err(|_| Problem::Response)
    }
    fn user(&self) -> Result<User> {
        if self.body.trim_ascii().is_empty() {
            return Err(Problem::Expired);
        }
        let session: Option<SessionBody> = self.decode()?;
        let user = session.ok_or(Problem::Expired)?.user;
        if user.id.trim().is_empty() {
            return Err(Problem::Response);
        }
        Ok(user)
    }
    fn body_token(&self) -> Result<Token> {
        #[derive(Deserialize)]
        struct Body {
            token: String,
        }
        Token::new(
            self.decode::<Body>()
                .map_err(|_| Problem::MissingToken)?
                .token,
        )
    }
    pub fn session(&self) -> Result<Token> {
        if let Some(header) = self.header.as_ref().filter(|h| !h.is_empty()) {
            return Token::new(
                header
                    .to_str()
                    .map_err(|_| Problem::MissingToken)?
                    .to_owned(),
            );
        }
        self.body_token()
    }

    fn confirm_session(&self, owner: &Token) -> Result<()> {
        #[derive(Deserialize)]
        struct Verified<'a> {
            #[serde(borrow)]
            session: Session<'a>,
        }
        #[derive(Deserialize)]
        struct Session<'a> {
            token: &'a str,
        }
        if self
            .session()
            .is_ok_and(|token| token.value() == owner.value())
            || serde_json::from_slice::<Verified>(&self.body)
                .is_ok_and(|verified| verified.session.token == owner.value())
        {
            return Ok(());
        }
        Err(Problem::Link)
    }
}

pub(crate) async fn send(request: RequestBuilder) -> Result<Reply> {
    read(execute(request).await?).await
}

async fn execute(request: RequestBuilder) -> Result<reqwest::Response> {
    request
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| Problem::Network)
}

async fn read(mut response: reqwest::Response) -> Result<Reply> {
    if response.status() == reqwest::StatusCode::UNAUTHORIZED
        && matches!(
            response.url().path(),
            "/api/auth/get-session" | "/api/machines" | "/api/realtime/tickets"
        )
    {
        return Err(Problem::Expired);
    }
    let body = read_body(&mut response).await?;
    if !response.status().is_success() {
        return Err(Problem::from_response(
            response.status().as_u16(),
            &body,
            response.url().path().starts_with("/api/auth/device"),
        ));
    }
    Ok(Reply {
        header: response.headers_mut().remove("set-auth-token"),
        body,
    })
}

async fn read_body(response: &mut reqwest::Response) -> Result<Zeroizing<Vec<u8>>> {
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.map_err(|_| Problem::Network)? {
        if body.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err(Problem::Response);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn session_validation_distinguishes_expired_tokens_from_unavailable_cloud() {
        use reqwest::ResponseBuilderExt;
        for (status, body, expected) in [
            (200, r#"{"user":{"id":"verified"}}"#, Ok("verified")),
            (200, " null ", Err(Problem::Expired)),
            (200, "  ", Err(Problem::Expired)),
            (401, r#"{"code":"SESSION_EXPIRED"}"#, Err(Problem::Expired)),
            (401, "", Err(Problem::Expired)),
            (503, "unavailable", Err(Problem::Http(503))),
            (200, r#"{"user":{"id":" "}}"#, Err(Problem::Response)),
            (200, "{", Err(Problem::Response)),
        ] {
            let response = http::Response::builder()
                .url("https://api.example/api/auth/get-session".parse().unwrap())
                .status(status)
                .body(body)
                .unwrap();
            let user = read(response.into()).await.and_then(|reply| reply.user());
            assert_eq!(
                user.as_ref().map(|u| u.id.as_str()).map_err(|e| *e),
                expected
            );
        }
    }

    #[tokio::test]
    async fn split_discovery_routes_authorization_to_api_and_realtime_to_socket() {
        let origin = Origin::parse("http://localhost:47676").unwrap();
        let info=serde_json::from_value(json!({"service":"codevisor-cloud","protocols":[2],"authProviders":["dev","email","unknown"],"endpoints":{"api":"http://127.0.0.1:18676","realtime":"http://127.0.0.1:47676"}})).unwrap();
        let cloud = Cloud::from_info(Client::new(), origin, info).unwrap();
        assert_eq!(cloud.providers, [Provider::Email, Provider::Dev]);
        let token = Token::new("opaque".into()).unwrap();
        let request = cloud.get("/api/auth/get-session", &token).build().unwrap();
        assert_eq!(
            request.url().as_str(),
            "http://127.0.0.1:18676/api/auth/get-session"
        );
        assert_eq!(request.headers()["authorization"], "Bearer opaque");
        assert!(request.headers()["authorization"].is_sensitive());
        assert_eq!(
            cloud.realtime.websocket().unwrap().as_str(),
            "ws://127.0.0.1:47676/connect"
        );
    }

    #[tokio::test]
    async fn prefer_bearer_header_and_reject_missing_or_unsafe_tokens() {
        for (header, body, expected) in [
            ("signed", "raw", Some("signed")),
            ("", "raw", Some("raw")),
            ("", "", None),
            ("", "bad\nvalue", None),
        ] {
            let response = http::Response::builder()
                .header("set-auth-token", header)
                .body(json!({"token":body}).to_string())
                .unwrap();
            let reply = read(response.into()).await.unwrap();
            assert_eq!(reply.session().ok().as_ref().map(Token::value), expected);
        }
    }
    #[tokio::test]
    async fn linking_confirms_only_the_same_signed_or_raw_session() {
        let response = http::Response::builder()
            .header("set-auth-token", "raw.signature")
            .body(r#"{"session":{"token":"raw"}}"#)
            .unwrap();
        let reply = read(response.into()).await.unwrap();
        for (value, expected) in [
            ("raw.signature", Ok(())),
            ("raw", Ok(())),
            ("raw.other", Err(Problem::Link)),
            ("unrelated", Err(Problem::Link)),
        ] {
            let owner = Token::new(value.to_owned()).unwrap();
            assert_eq!(reply.confirm_session(&owner), expected);
        }
    }

    #[tokio::test]
    async fn error_copy_never_includes_server_detail() {
        for (status, body, expected) in [
            (
                403,
                r#"{"code":"EMAIL_NOT_VERIFIED"}"#,
                Problem::NotVerified,
            ),
            (
                503,
                r#"{"code":"EMAIL_DELIVERY_FAILED"}"#,
                Problem::Delivery,
            ),
            (401, "", Problem::Expired),
            (400, r#"{"message":"private"}"#, Problem::Http(400)),
            (302, "private", Problem::Http(302)),
        ] {
            let response = http::Response::builder().status(status).body(body).unwrap();
            assert_eq!(read(response.into()).await.err(), Some(expected));
        }
    }
}

#[cfg(test)]
mod authentication {
    use super::*;
    use crate::email::{Outcome, Step::*};

    #[tokio::test]
    async fn only_login_and_verification_can_adopt_a_session() {
        for (step, resend) in [
            (SignUp, false),
            (SignIn, false),
            (Verify { signup: true }, false),
            (Verify { signup: false }, true),
            (Forgot, false),
            (Reset, true),
            (Reset, false),
        ] {
            let reply = read(http::Response::new(r#"{"token":"offered"}"#).into()).await;
            let result = Outcome::from_response(step, resend, reply).unwrap();
            match (step, resend, result) {
                (SignIn | Verify { .. }, false, Outcome::Session(t)) => {
                    assert_eq!(t.value(), "offered")
                }
                (SignUp, false, Outcome::Next(next @ Verify { .. }, None)) => {
                    assert_eq!(next.back(), Some(SignUp))
                }
                (Forgot, false, Outcome::Next(Reset, None)) => {
                    assert_eq!(Reset.back(), Some(Forgot))
                }
                (Reset, false, Outcome::Next(Updated, None)) => {
                    assert_eq!(Updated.back(), Some(SignIn))
                }
                (Verify { .. } | Reset, true, Outcome::Resent) => {}
                _ => panic!("incorrect transition from {step:?}, resend {resend}"),
            }
        }
    }
    #[test]
    fn delivery_failure_keeps_the_signup_verification_screen_recoverable() {
        let result = Outcome::from_response(SignUp, false, Err(Problem::Delivery)).unwrap();
        assert!(matches!(
            result,
            Outcome::Next(Verify { signup: true }, Some(Problem::Delivery))
        ));
        assert!(matches!(
            Outcome::from_response(SignIn, false, Err(Problem::Delivery)),
            Err(Problem::Delivery)
        ));
    }
}
