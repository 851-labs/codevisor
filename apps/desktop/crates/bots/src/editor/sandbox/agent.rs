use super::{Result, Route};
use crate::models::Capability;
use anyhow::{Context, ensure};
use serde_json::Value;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::{Instant, sleep};
use url::form_urlencoded;

const STALL_LIMIT: Duration = Duration::from_secs(180);
const WAIT_LIMIT: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, PartialEq)]
enum Probe {
    Installing,
    Waiting(&'static str),
    Ready,
}

fn capability_path(harness: &str) -> String {
    let mut query = form_urlencoded::Serializer::new(String::new());
    query
        .append_pair("cwd", "")
        .append_pair("harnessId", harness);
    format!("/v1/capabilities?{}", query.finish())
}

pub(super) async fn wait(
    route: &Route,
    device: &str,
    model: &Capability,
    status: &watch::Sender<String>,
) -> Result<()> {
    let path = capability_path(&model.harness.id);
    let deadline = Instant::now() + WAIT_LIMIT;
    let mut stalled = Instant::now() + STALL_LIMIT;
    loop {
        route.verify_guest(device).await?;
        let probe = match route.client().get::<Value>(&path).await {
            Ok(response) => probe(response, model)?,
            Err(_) => Probe::Waiting("Waiting for the agent list."),
        };
        let reason = match probe {
            Probe::Ready => return Ok(()),
            Probe::Installing => {
                stalled = Instant::now() + STALL_LIMIT;
                "Installing the selected agent…"
            }
            Probe::Waiting(reason) => reason,
        };
        status.send_if_modified(|message| {
            if message.as_str() == reason {
                return false;
            }
            *message = reason.into();
            true
        });
        ensure!(
            Instant::now() < deadline.min(stalled),
            "The agent took too long to start. {reason}"
        );
        sleep(Duration::from_secs(1)).await;
    }
}

fn probe(mut response: Value, selected: &Capability) -> Result<Probe> {
    let mut matches = response
        .get_mut("harnesses")
        .and_then(Value::as_array_mut)
        .context("Invalid sandbox agent list.")?
        .iter_mut()
        .filter(|item| item["harness"]["id"].as_str() == Some(selected.harness.id.as_str()));
    let Some(item) = matches.next() else {
        return Ok(Probe::Waiting("The selected agent isn’t available."));
    };
    ensure!(
        matches.next().is_none(),
        "The sandbox returned conflicting agents."
    );
    let harness = &item["harness"];
    ensure!(
        harness["lifecycle"]["phase"] != "failed",
        "The selected agent failed to start in the sandbox."
    );
    if matches!(
        harness["lifecycle"]["phase"].as_str(),
        Some("installing" | "updating")
    ) {
        return Ok(Probe::Installing);
    }
    if !harness["auth"].is_null()
        && !matches!(
            harness["auth"]["state"].as_str(),
            Some("authenticated" | "notRequired")
        )
    {
        return Ok(Probe::Waiting("Waiting for the agent to sign in…"));
    }
    if harness["enabled"] == false
        || (!harness["readiness"].is_null() && harness["readiness"]["state"] != "ready")
    {
        return Ok(Probe::Waiting("The agent isn’t ready."));
    }
    let capability: Capability = serde_json::from_value(item.take())?;
    let model = selected.model().context("Choose a model.")?;
    ensure!(
        capability.model().is_some_and(|field| field.id == model.id
            && field
                .options
                .iter()
                .any(|option| option.value == model.current_value)),
        "The selected model isn’t available in this sandbox."
    );
    Ok(Probe::Ready)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn startup_waits_for_install_and_sign_in_then_checks_the_selected_model() {
        let agent = json!({
            "harness":{"id":"cli","name":"CLI","enabled":true,"readiness":{"state":"ready"}},
            "configOptions":[{"id":"model","name":"Model","currentValue":"a",
                "options":[{"value":"a","name":"A"}]}]
        });
        let selected = serde_json::from_value(agent.clone()).unwrap();
        let check = |item| probe(json!({"harnesses":[item]}), &selected);
        let mut guest = agent.clone();
        guest["harness"]["lifecycle"] = json!({"phase":"installing"});
        assert_eq!(check(guest.clone()).unwrap(), Probe::Installing);
        guest["harness"]["lifecycle"] = json!({"phase":"idle"});
        guest["harness"]["auth"] = json!({"state":"expired"});
        assert!(matches!(check(guest.clone()).unwrap(), Probe::Waiting(_)));
        guest["harness"]["auth"] = json!({"state":"authenticated"});
        assert_eq!(check(guest.clone()).unwrap(), Probe::Ready);
        guest["configOptions"][0]["options"][0]["value"] = json!("b");
        assert!(check(guest).is_err());
        assert!(probe(json!({"harnesses":[agent,agent]}), &selected).is_err());
    }
}
