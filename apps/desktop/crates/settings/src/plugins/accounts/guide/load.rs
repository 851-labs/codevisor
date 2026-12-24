use super::*;
use reqwest::{RequestBuilder, StatusCode};
use std::time::Duration;

const CONNECT_ATTEMPTS: usize = 10;

#[derive(Clone)]
struct Load {
    path: String,
    id: String,
    fields: Vec<ConfigField>,
    summary: GuideSummary,
    sign_in: Option<String>,
}

enum Next {
    Guide(Rc<SetupGuide>),
    SignIn(Load, CloudStep),
    Retry(Load),
}

#[derive(Deserialize)]
pub(super) struct CloudStep {
    title: String,
    detail: String,
}

pub(super) enum Response<T> {
    Success(T),
    CloudSignIn(CloudStep),
    InvalidField(String),
}

pub(in crate::plugins::accounts) fn start(
    path: String,
    fields: Vec<ConfigField>,
    summary: GuideSummary,
) -> Action {
    Action::new(move |pane, cx| {
        Load {
            path: path.clone(),
            id: uuid::Uuid::new_v4().to_string(),
            fields: fields.clone(),
            summary: summary.clone(),
            sign_in: None,
        }
        .begin(pane, cx);
    })
}

impl Load {
    fn target(&self) -> String {
        format!("{}/{}/guide", self.path, self.id)
    }

    fn begin(self, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        let Some(client) = pane.client().cloned() else {
            return;
        };
        if let Some(form) = &mut pane.form {
            form.poll = None;
        }
        let target = self.target();
        pane.run(
            cx,
            async move { Ok(fetch(client, target).await) },
            move |pane, result, cx| self.finish(result, pane, cx),
        );
    }

    fn retry(&self) -> Action {
        let load = self.clone();
        Action::new(move |pane, cx| load.clone().begin(pane, cx))
    }

    fn next(mut self, result: Result<Response<Guide>>) -> Next {
        match result {
            Ok(Response::Success(guide)) if guide.valid(&self.id, &self.fields) => {
                Next::Guide(Rc::new(SetupGuide {
                    path: self.path,
                    guide,
                    fields: self.fields,
                    cloud_step: self.sign_in,
                    furthest: Cell::new(0),
                }))
            }
            Ok(Response::CloudSignIn(step)) => {
                self.sign_in.get_or_insert_with(|| step.title.clone());
                Next::SignIn(self, step)
            }
            _ => Next::Retry(self),
        }
    }

    fn finish(
        self,
        result: Result<Response<Guide>>,
        pane: &mut SettingsPane,
        cx: &mut Context<SettingsPane>,
    ) {
        let form = match self.next(result) {
            Next::Guide(flow) => flow.form(),
            Next::SignIn(load, step) => {
                let mut form = load.cloud_form(step, pane.cloud.is_some());
                form.poll = pane
                    .client()
                    .cloned()
                    .map(|client| load.after_sign_in(client, cx));
                form
            }
            Next::Retry(load) => {
                let retry = load.retry();
                Form::new(load.summary.title, "Try Again", move |_| Ok(retry.clone()))
                    .note("Couldn’t load setup steps. Check your connection and try again.")
            }
        };
        pane.edit(form, cx);
    }

    fn cloud_form(&self, step: CloudStep, signed_in: bool) -> Form {
        let account = Action::event(SettingsEvent::Account);
        let retry = self.retry();
        let title = format!(
            "{} · 1 of {}",
            self.summary.title,
            self.summary.steps.len() + 1
        );
        let mut form = if signed_in {
            Form::new(title, "Try Again", move |_| Ok(retry.clone())).extra("Account…", account)
        } else {
            Form::new(title, "Sign In", move |_| Ok(account.clone())).extra("Try Again", retry)
        };
        form = form.field(
            Field::new("cloud", format!("1. {}", step.title))
                .help(step.detail)
                .info("Current"),
        );
        for (i, step) in self.summary.steps.iter().enumerate() {
            form = form.field(
                Field::new(
                    format!("upcoming-{i}"),
                    format!("{}. {}", i + 2, step.title),
                )
                .info(""),
            );
        }
        form
    }

    fn after_sign_in(self, client: Client, cx: &mut Context<SettingsPane>) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            let mut attempts = 0;
            loop {
                cx.background_executor().timer(Duration::from_secs(1)).await;
                let Ok(signed_in) = weak.read_with(cx, |pane, _| pane.cloud.is_some()) else {
                    return;
                };
                if !signed_in {
                    continue;
                }
                let result = desktop_core::background(fetch(client.clone(), self.target())).await;
                if !matches!(weak.read_with(cx, |pane, _| pane.cloud.is_some()), Ok(true)) {
                    continue;
                }
                attempts += 1;
                if let Ok(Response::CloudSignIn(step)) = result {
                    if attempts < CONNECT_ATTEMPTS {
                        continue;
                    }
                    let _ = weak.update(cx, |pane, cx| {
                        pane.edit(self.cloud_form(step, true), cx);
                        pane.message = Some("Check the Cloud connection on the machine running this plugin, then try again.".into());
                    });
                    return;
                }
                let _ = weak.update(cx, |pane, cx| self.finish(result, pane, cx));
                return;
            }
        })
    }
}

async fn fetch(client: Client, target: String) -> Result<Response<Guide>> {
    request(client.request(Method::GET, &target)?).await
}

pub(super) async fn request<T: serde::de::DeserializeOwned>(
    request: RequestBuilder,
) -> Result<Response<T>> {
    let response = request
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|e| e.without_url())?;
    let status = response.status();
    if status.is_success() {
        return Ok(Response::Success(response.json().await?));
    }
    let failure = response.json::<Value>().await.unwrap_or_default();
    refusal(status, failure)
}

fn refusal<T>(status: StatusCode, failure: Value) -> Result<Response<T>> {
    match (
        status,
        failure["code"].as_str(),
        failure["details"]["key"].as_str(),
    ) {
        (StatusCode::CONFLICT, Some("cloudSignInRequired"), _) => {
            let step = serde_json::from_value::<CloudStep>(failure["details"]["step"].clone())
                .unwrap_or_else(|_| CloudStep {
                    title: "Sign in to Codevisor Cloud".into(),
                    detail: "Sign in to Codevisor Cloud to get a webhook URL for this account."
                        .into(),
                });
            Ok(Response::CloudSignIn(step))
        }
        (StatusCode::BAD_REQUEST, Some("accountFieldInvalid"), Some(key)) => {
            Ok(Response::InvalidField(key.into()))
        }
        _ => Err(desktop_core::ServerError {
            status,
            message: String::new(),
        }
        .into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_sign_in_and_retry_keep_the_same_account_and_complete_the_first_step() {
        let load = Load {
            path: path("example"),
            id: "account".into(),
            fields: vec![],
            summary: serde_json::from_value(json!({
                "title":"Connect Example","summary":"Example",
                "steps":[{"title":"Confirm","detail":"Review access."}]
            }))
            .unwrap(),
            sign_in: None,
        };
        let blocked = refusal(
            StatusCode::CONFLICT,
            json!({
                "code":"cloudSignInRequired", "details":{"step":{
                    "title":"Sign in to Codevisor Cloud", "detail":"Connect Example."
                }}
            }),
        );
        let Next::SignIn(load, step) = load.next(blocked) else {
            panic!()
        };
        assert_eq!(step.detail, "Connect Example.");
        assert_eq!(
            load.cloud_form(step, false).title,
            "Connect Example · 1 of 2"
        );
        let Next::Retry(load) = load.next(Err(anyhow::anyhow!("offline"))) else {
            panic!()
        };
        assert_eq!(load.target(), "/v1/plugins/example/accounts/account/guide");
        let resolved = |id: &str| {
            Ok(Response::Success(
                serde_json::from_value(json!({
                    "accountId":id, "title":"Connect Example", "summary":"Example",
                    "steps":[{"title":"Confirm","detail":"Review access."}]
                }))
                .unwrap(),
            ))
        };
        let Next::Retry(load) = load.next(resolved("different")) else {
            panic!()
        };
        let Next::Guide(flow) = load.next(resolved("account")) else {
            panic!()
        };
        assert_eq!(flow.form().title, "Connect Example · 2 of 2");
        assert_eq!(
            flow.draft(&Values(Default::default())).unwrap(),
            json!({"id":"account","values":{}})
        );
    }

    #[test]
    fn only_structured_refusals_can_request_sign_in_or_identify_a_rejected_field() {
        let failure = |body| refusal::<Account>(StatusCode::BAD_REQUEST, body);
        let field = failure(json!({"code":"accountFieldInvalid","details":{"key":"address"}}));
        assert!(matches!(field, Ok(Response::InvalidField(key)) if key == "address"));
        let body = json!({"code":"cloudSignInRequired","error":"private"});
        assert!(failure(body.clone()).is_err());
        let cloud = refusal::<Guide>(StatusCode::CONFLICT, body);
        let Ok(Response::CloudSignIn(step)) = cloud else {
            panic!()
        };
        assert_eq!(step.title, "Sign in to Codevisor Cloud");
        assert!(!step.detail.contains("private"));
        assert!(failure(json!({"error":"cloudSignInRequired"})).is_err());
    }
}
