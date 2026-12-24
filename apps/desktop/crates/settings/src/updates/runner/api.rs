use super::*;
use serde::{Serialize, de::DeserializeOwned};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    device_id: &'a str,
    channel: Channel,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Info {
    pub current_version: String,
    pub latest_version: String,
    pub channel: Channel,
    pub update_available: bool,
    pub checked_at: String,
    pub last_apply: Option<Report>,
}

#[derive(Deserialize)]
pub(super) struct Report {
    pub state: Progress,
    pub at: String,
    pub message: Option<String>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Progress {
    Draining,
    Failed,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    accepted: bool,
    draining: Option<bool>,
    target_version: Option<String>,
}

impl Receipt {
    fn target(self) -> Result<Option<String>, &'static str> {
        match (self.accepted, self.draining, self.target_version) {
            (false, None, None) => Ok(None),
            (true, Some(true), Some(version)) if !version.trim().is_empty() => Ok(Some(version)),
            _ => Err("Cloud didn’t confirm the runner update. Check again."),
        }
    }
}

#[derive(Deserialize)]
struct Failure {
    code: Option<String>,
}

fn failure(status: u16, code: Option<&str>) -> &'static str {
    match (status, code) {
        (409, Some("sandboxConsentNeeded")) => {
            "Review the sandbox statement in Sandboxes before updating."
        }
        (401 | 403, _) => "Sign in to Codevisor Cloud to manage runner updates.",
        (404 | 409, _) => "This sandbox changed or is busy. Check again.",
        (503, _) => "Cloud couldn’t find a compatible runner release.",
        _ => "Couldn’t verify the runner update with Codevisor Cloud.",
    }
}

impl Target {
    pub(super) fn request(
        &self,
        cloud: &CloudSession,
        channel: Channel,
        apply: bool,
    ) -> Result<reqwest::RequestBuilder> {
        Ok(cloud
            .runner_update_request(&self.sandbox, apply)?
            .json(&Request {
                device_id: &self.device,
                channel,
            }))
    }
}

impl Route {
    async fn post<T: DeserializeOwned>(
        &self,
        channel: Channel,
        apply: bool,
    ) -> Result<T, &'static str> {
        let cloud = self.access.session().ok_or(STALE)?;
        let request = self
            .target
            .request(&cloud, channel, apply)
            .map_err(|_| STALE)?;
        let response = request
            .send()
            .await
            .map_err(|_| "Couldn’t reach Codevisor Cloud. Check again.")?;
        let status = response.status();
        if !status.is_success() {
            let code = response.json::<Failure>().await.ok().and_then(|e| e.code);
            return Err(failure(status.as_u16(), code.as_deref()));
        }
        let value = response
            .json()
            .await
            .map_err(|_| "Unexpected runner update response. Check again.")?;
        self.access.session().ok_or(STALE)?;
        Ok(value)
    }

    pub(super) async fn info(&self, channel: Channel) -> Result<Info, &'static str> {
        let info: Info = self.post(channel, false).await?;
        if info.channel != channel
            || info.current_version.trim().is_empty()
            || info.latest_version.trim().is_empty()
        {
            return Err(STALE);
        }
        Ok(info)
    }

    pub(super) async fn apply(
        &self,
        host: &Host,
        channel: Channel,
    ) -> Result<Option<String>, &'static str> {
        self.target.client(host)?;
        self.post::<Receipt>(channel, true).await?.target()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updates::tests::decode;

    #[test]
    fn requests_bind_both_operations_to_the_session_origin_and_device() {
        let cloud = CloudSession::new("https://cloud.example.test:8443", "fixture").unwrap();
        let mut target = Target {
            sandbox: "box-1".into(),
            device: "device-2".into(),
        };
        for (apply, suffix, channel, expected) in [
            (false, "", Channel::Stable, "stable"),
            (true, "/apply", Channel::Alpha, "alpha"),
        ] {
            let request = target
                .request(&cloud, channel, apply)
                .unwrap()
                .build()
                .unwrap();
            assert_eq!(request.method(), reqwest::Method::POST);
            assert_eq!(
                request.url().as_str(),
                format!("https://cloud.example.test:8443/api/sandboxes/box-1/update{suffix}")
            );
            let auth = &request.headers()[reqwest::header::AUTHORIZATION];
            assert!(auth.is_sensitive());
            assert_eq!(auth, "Bearer fixture");
            assert!(!request.headers().contains_key("x-api-key"));
            let body: Value =
                serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
            assert_eq!(body, json!({"deviceId":"device-2","channel":expected}));
        }
        for invalid in [
            "",
            ".",
            "..",
            "../apply",
            "a?b",
            "a%2Fb",
            "https://wrong.invalid",
        ] {
            target.sandbox = invalid.into();
            assert!(target.request(&cloud, Channel::Stable, true).is_err());
        }
    }

    #[test]
    fn only_an_accepted_draining_receipt_starts_tracking() {
        let target = |data| decode::<Receipt>(data).target();
        assert_eq!(target(json!({"accepted":false})), Ok(None));
        assert_eq!(
            target(json!({"accepted":true,"targetVersion":"2","draining":true})),
            Ok(Some("2".into()))
        );
        assert!(target(json!({"accepted":true,"draining":true})).is_err());
        assert!(target(json!({"accepted":true,"targetVersion":"2"})).is_err());
        assert_ne!(
            failure(409, Some("sandboxConsentNeeded")),
            failure(409, None)
        );
    }
}
