use super::api::Outcome;
use super::guide::{Resolution, Resolved, Step};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, ServerError};
use reqwest::{Method, RequestBuilder, StatusCode};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use std::time::Duration;

const CLOUD_ATTEMPTS: usize = 10;

#[derive(Deserialize)]
struct Account {
    id: String,
}

#[derive(Deserialize)]
#[serde(tag = "code", rename_all = "camelCase")]
enum Refusal {
    CloudSignInRequired {
        details: CloudStep,
    },
    AccountFieldInvalid {
        details: InvalidField,
        error: String,
    },
    CloudUnavailable,
}

#[derive(Deserialize)]
struct CloudStep {
    step: Step,
}

#[derive(Deserialize)]
struct InvalidField {
    key: String,
}

pub(super) async fn resolve(client: Client, target: String, resume: bool) -> Result<Resolution> {
    let mut remaining = if resume { CLOUD_ATTEMPTS - 1 } else { 0 };
    loop {
        let (status, body) = send(client.request(Method::GET, &target)?).await?;
        let result = resolution(status, &body)?;
        if !matches!(result, Resolution::Cloud(_)) || remaining == 0 {
            return Ok(result);
        }
        remaining -= 1;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

pub(super) async fn save(client: &Client, path: &str, draft: &Value, id: &str) -> Result<Outcome> {
    let (status, body) = send(client.request(Method::POST, path)?.json(draft)).await?;
    saved(status, &body, id, draft)
}

async fn send(request: RequestBuilder) -> Result<(StatusCode, Vec<u8>)> {
    let response = request
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|error| error.without_url())?;
    let status = response.status();
    let body = response
        .bytes()
        .await
        .map_err(|error| error.without_url())?;
    Ok((status, body.to_vec()))
}

fn resolution(status: StatusCode, body: &[u8]) -> Result<Resolution> {
    if status.is_success() {
        return Ok(Resolution::Ready(decode::<Resolved>(body)?));
    }
    match refusal(status, body)? {
        Refusal::CloudSignInRequired { details } if status == StatusCode::CONFLICT => {
            Ok(Resolution::Cloud(details.step))
        }
        Refusal::CloudUnavailable => {
            anyhow::bail!("Couldn’t reach Codevisor Cloud. Check your connection and try again.")
        }
        _ => anyhow::bail!("Couldn’t load the setup steps. Try again."),
    }
}

fn saved(status: StatusCode, body: &[u8], id: &str, draft: &Value) -> Result<Outcome> {
    if status.is_success() {
        let account: Account = decode(body)?;
        ensure!(
            account.id == id,
            "Couldn’t confirm the saved account. Check the connection."
        );
        return Ok(Outcome::Saved);
    }
    match refusal(status, body)? {
        Refusal::AccountFieldInvalid { details, error } if status == StatusCode::BAD_REQUEST => {
            Ok(Outcome::Rejected {
                key: details.key,
                message: rejection_message(&error, draft),
            })
        }
        _ => anyhow::bail!("Couldn’t save the account. Try again."),
    }
}

fn rejection_message(error: &str, draft: &Value) -> String {
    let error = error.trim();
    let echoed = draft["values"]
        .as_object()
        .into_iter()
        .flat_map(|values| values.values())
        .filter_map(Value::as_str)
        .any(|value| !value.is_empty() && error.contains(value));
    if error.is_empty() || echoed {
        return "The plugin rejected this field. Check its value and try again.".into();
    }
    error.chars().take(1024).collect()
}

fn decode<T: DeserializeOwned>(body: &[u8]) -> Result<T> {
    serde_json::from_slice(body).context("Unexpected response from Codevisor Server")
}

fn refusal(status: StatusCode, body: &[u8]) -> Result<Refusal> {
    serde_json::from_slice(body).map_err(|_| {
        ServerError {
            status,
            message: String::new(),
        }
        .into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::{
        api::Operation,
        fields::{Field, values},
        guide::{Action, Guide},
    };
    use serde_json::json;

    const ID: &str = "00000000-0000-4000-8000-000000000001";

    fn fields() -> Vec<Field> {
        serde_json::from_value(json!([
            {"key":"workspace","label":"Workspace","type":"string","required":true},
            {"key":"token","label":"Token","type":"secret","required":true},
            {"key":"generated","label":"Generated","type":"string","generated":true},
            {"key":"hidden","label":"Hidden","type":"string","when":{"key":"workspace","op":"eq","value":"other"}}
        ])).unwrap()
    }

    fn preview() -> Guide {
        let steps = serde_json::from_value(json!([
            {"title":"Choose workspace","detail":"Preview"},
            {"title":"Create","detail":"Preview"},
            {"title":"Connect","detail":"Preview"}
        ]))
        .unwrap();
        Guide::new("/v1/plugins/s%2F1/accounts".into(), ID.into(), steps)
    }

    fn resolved(url: &str) -> Resolution {
        let body = json!({
            "accountId":ID, "title":"Connect", "summary":"Setup",
            "steps":[
                {"title":"Workspace","detail":"Select","fields":["workspace","hidden","generated"]},
                {"title":"Create","detail":"Open settings","fields":[], "link":{"title":"Create App","url":url}},
                {"title":"Connect","detail":"Enter token","fields":["token"]}
            ]
        });
        resolution(StatusCode::OK, &serde_json::to_vec(&body).unwrap()).unwrap()
    }

    fn draft(i: usize) -> String {
        [" Team +&/ ", "fixture", "generated", "hidden"][i].into()
    }

    #[test]
    fn cloud_resume_keeps_one_completed_step_and_posts_only_the_resolved_account() {
        let mut guide = preview();
        let fields = fields();
        let target = guide.target();
        assert_eq!(target, format!("/v1/plugins/s%2F1/accounts/{ID}/guide"));
        let cloud = || {
            resolution(StatusCode::CONFLICT, br#"{"code":"cloudSignInRequired","details":{"step":{"title":"Cloud","detail":"Connect Cloud","fields":[]}}}"#).unwrap()
        };
        guide.apply(cloud(), &fields).unwrap();
        assert_eq!(guide.steps[0].detail, "Connect Cloud");
        assert_eq!(guide.steps[1].title, "Choose workspace");
        assert_eq!(guide.action(&fields, draft).unwrap(), Action::SignIn);
        guide.signed_in();
        guide.apply(cloud(), &fields).unwrap();
        assert_eq!(guide.action(&fields, draft).unwrap(), Action::Retry);
        assert_eq!(guide.target(), target);
        guide
            .apply(
                resolved("https://example.test/create?name={{fields.workspace}}"),
                &fields,
            )
            .unwrap();
        assert_eq!(guide.current(), Some(1));
        assert!(guide.finished(0));
        assert!(!guide.can_revisit(0));
        assert_eq!(guide.back(), None);
        assert_eq!(guide.steps[1].title, "Workspace");
        assert!(guide.action(&fields, |_| " ".into()).is_err());
        assert_eq!(
            guide
                .action(&fields, |i| if i == 0 { draft(i) } else { String::new() })
                .unwrap(),
            Action::Next(None)
        );
        guide.advance();
        assert_eq!(guide.primary(), "Create App");
        assert_eq!(
            guide.action(&fields, draft).unwrap(),
            Action::Next(Some(
                "https://example.test/create?name=Team%20%2B%26%2F".into()
            ))
        );
        guide.advance();
        assert!(
            guide
                .action(&fields, |i| if i == 1 { String::new() } else { draft(i) })
                .is_err()
        );
        assert_eq!(guide.action(&fields, draft).unwrap(), Action::Connect);
        let call = Operation::Guide(guide)
            .call(values(&fields, draft).unwrap(), None, true, true)
            .unwrap();
        assert_eq!(call.route, "/v1/plugins/s%2F1/accounts");
        assert_eq!(
            call.body,
            json!({"id":ID, "values":{"workspace":"Team +&/","token":"fixture"}})
        );
        assert!(saved(StatusCode::OK, br#"{"id":"other"}"#, ID, &call.body).is_err());
        let response = serde_json::to_vec(&json!({"id":ID})).unwrap();
        assert!(matches!(
            saved(StatusCode::OK, &response, ID, &call.body),
            Ok(Outcome::Saved)
        ));
    }

    #[test]
    fn invalid_guide_cannot_submit_the_preview_or_an_unrelated_account() {
        let fields = fields();
        let mut guide = preview();
        for response in [
            json!({"accountId":"other","title":"Wrong","steps":[{"title":"Both","detail":"","fields":["workspace","token"]}]}),
            json!({"accountId":ID,"title":"Missing","steps":[{"title":"First","detail":"","fields":["workspace"]}]}),
            json!({"accountId":ID,"title":"Unknown","steps":[{"title":"Both","detail":"","fields":["workspace","token","unknown"]}]}),
        ] {
            let result =
                resolution(StatusCode::OK, &serde_json::to_vec(&response).unwrap()).unwrap();
            assert!(guide.apply(result, &fields).is_err());
            assert_eq!(guide.action(&fields, draft).unwrap(), Action::Retry);
        }
        assert!(
            Operation::Guide(guide)
                .call(json!({}), None, false, false)
                .is_err()
        );
    }

    #[test]
    fn revisiting_and_rejection_keep_the_reached_steps_and_require_a_complete_draft() {
        let fields = fields();
        let mut guide = preview();
        guide
            .apply(resolved("https://example.test"), &fields)
            .unwrap();
        assert_eq!(guide.current(), Some(0));
        guide.revisit(2);
        assert_eq!(guide.current(), Some(0));
        guide.advance();
        guide.advance();
        let body = json!({"values":values(&fields, draft).unwrap()});
        let reply = br#"{"code":"accountFieldInvalid","details":{"key":"workspace"},"error":"Choose another workspace."}"#;
        let Outcome::Rejected { key, message } =
            saved(StatusCode::BAD_REQUEST, reply, ID, &body).unwrap()
        else {
            panic!()
        };
        guide.reject(&key);
        assert_eq!(guide.current(), Some(0));
        assert_eq!(message, "Choose another workspace.");
        assert!(guide.finished(1));
        guide.revisit(2);
        assert_eq!(guide.back(), Some(1));
        assert!(
            guide
                .action(&fields, |i| if i == 0 { String::new() } else { draft(i) })
                .is_err()
        );
        assert!(!rejection_message("Rejected fixture", &body).contains("fixture"));
    }

    #[test]
    fn guide_links_only_interpolate_visible_nonsecret_earlier_query_values() {
        let fields = fields();
        for url in [
            "https://{{fields.workspace}}/create",
            "https://example.test/{{fields.workspace}}",
            "https://example.test/?{{fields.workspace}}=x",
            "https://example.test/#{{fields.workspace}}",
            "https://example.test/?a={{fields.hidden}}",
            "https://example.test/?a={{fields.generated}}",
            "https://example.test/?a={{fields.unknown}}",
            "https://example.test/?a={{fields.token}}",
            "https://user@example.test/",
            "http://example.test/",
            "file:///tmp/path",
        ] {
            let mut guide = preview();
            guide.apply(resolved(url), &fields).unwrap();
            guide.advance();
            assert!(guide.action(&fields, draft).is_err(), "{url}");
        }
    }
}
