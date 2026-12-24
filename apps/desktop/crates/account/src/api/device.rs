use super::{Cloud, Problem, Provider, Reply, Result, Token, execute, read, read_body, send};
use reqwest::{RequestBuilder, Response, StatusCode};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use url::Url;

const CLIENT_ID: &str = "codevisor-machine";
const GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";
const MAX_LIFETIME: Duration = Duration::from_secs(1800);
const SLOW_DOWN: Duration = Duration::from_secs(5);
const EXPIRED: Problem = Problem::Message("The sign-in code expired. Sign in again.");
const DENIED: Problem = Problem::Message("Sign-in was denied in your browser.");

pub(crate) struct DeviceGrant {
    pub url: Url,
    pub user_code: String,
    cloud: Cloud,
    code: Token,
    interval: Duration,
    lifetime: Duration,
}

#[derive(Deserialize)]
struct Codes {
    device_code: String,
    user_code: String,
    expires_in: u64,
    interval: u64,
}

impl DeviceGrant {
    pub async fn request(cloud: Cloud, provider: Provider) -> Result<Self> {
        let reply = send(Self::code_request(&cloud)).await?;
        Self::from_reply(cloud, provider, reply)
    }

    pub async fn wait(self) -> Result<Token> {
        timeout(self.lifetime, self.poll())
            .await
            .map_err(|_| EXPIRED)?
    }

    fn code_request(cloud: &Cloud) -> RequestBuilder {
        cloud
            .post("/api/auth/device/code")
            .json(&json!({"client_id": CLIENT_ID}))
    }

    fn from_reply(cloud: Cloud, provider: Provider, reply: Reply) -> Result<Self> {
        let codes: Codes = reply.decode()?;
        let lifetime = Duration::from_secs(codes.expires_in).min(MAX_LIFETIME);
        let interval = Duration::from_secs(codes.interval.max(1));
        if interval >= lifetime {
            return Err(EXPIRED);
        }
        let code = Token::new(codes.device_code).map_err(|_| Problem::Response)?;
        if code.value() == codes.user_code {
            return Err(Problem::Response);
        }
        Ok(Self {
            url: cloud.origin.login_url(provider, &codes.user_code)?,
            user_code: codes.user_code,
            cloud,
            code,
            interval,
            lifetime,
        })
    }

    fn token_request(&self) -> RequestBuilder {
        self.cloud.post("/api/auth/device/token").json(&json!({
            "grant_type": GRANT_TYPE,
            "client_id": CLIENT_ID,
            "device_code": self.code.value()
        }))
    }

    async fn poll(&self) -> Result<Token> {
        let mut interval = self.interval;
        loop {
            sleep(interval).await;
            let response = execute(self.token_request()).await?;
            if let Some(token) = poll_result(response, &mut interval).await? {
                return Ok(token);
            }
        }
    }
}

async fn poll_result(mut response: Response, interval: &mut Duration) -> Result<Option<Token>> {
    #[derive(Deserialize)]
    struct Granted {
        access_token: String,
    }
    #[derive(Deserialize)]
    struct Failure {
        error: String,
    }

    if response.status() != StatusCode::BAD_REQUEST {
        let granted: Granted = read(response).await?.decode()?;
        return Token::new(granted.access_token).map(Some);
    }

    let body = read_body(&mut response).await?;
    let failure: Failure = serde_json::from_slice(&body).map_err(|_| Problem::Response)?;
    match failure.error.as_str() {
        "authorization_pending" => Ok(None),
        "slow_down" => {
            *interval += SLOW_DOWN;
            Ok(None)
        }
        "access_denied" => Err(DENIED),
        "expired_token" => Err(EXPIRED),
        _ => Err(Problem::SignIn),
    }
}

#[cfg(test)]
mod tests;
