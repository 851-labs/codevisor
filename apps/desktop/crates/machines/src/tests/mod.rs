mod machines;
mod providers;
mod sandboxes;

use crate::{
    api::Data,
    catalog::{Account, Vendor},
    editor::Editor,
    fields::{Field, Options, Value},
    operation::Operation,
    sandbox::{Lifecycle, Sandbox},
};
use serde_json::json;

fn vendor() -> Vendor {
    serde_json::from_value(json!({
        "id":"daytona","displayName":"Daytona","sandboxNoun":"sandbox","tested":true,
        "accountFields":[{"key":"apiKey","label":"API key","type":"secret","required":true}],
        "profileFields":[
            {"key":"platform","label":"OS","type":"choice","required":true,"default":"linux",
             "choices":[{"value":"linux","label":"Linux"},{"value":"win32","label":"Windows"}]},
            {"key":"cpu","label":"CPUs","type":"number","required":false,"default":8,"min":1,"steps":[1,2,4,8],"visibleWhen":{"key":"platform","value":"linux"}},
            {"key":"pauseAfter","label":"Pause","type":"choice","required":false,"section":"lifecycle","default":"30","choices":[{"value":"30","label":"30 min"}]}
        ]
    })).unwrap()
}

fn account() -> Account {
    serde_json::from_value(
        json!({"id":"abc","provider":"daytona","values":{},"secretsSet":["apiKey"]}),
    )
    .unwrap()
}

fn saved(editor: &Editor) -> serde_json::Value {
    let Ok(Operation::Save(save)) = editor.operation() else {
        panic!("expected a valid save")
    };
    serde_json::to_value(save).unwrap()
}

#[test]
fn saved_credentials_are_never_prefilled_or_overwritten_by_an_empty_field() {
    let mut account = account();
    account
        .values
        .insert("apiKey".into(), Value::Text("sensitive".into()));
    let mut form = Editor::provider(&Data::default(), &vendor(), Some(&account));
    assert!(form.text("apiKey").is_empty());
    assert_eq!(saved(&form), json!({"provider":"daytona","values":{}}));
    form.draft
        .insert("apiKey".into(), Value::Text(" replacement ".into()));
    assert_eq!(saved(&form)["values"], json!({"apiKey":"replacement"}));
    assert!(
        Editor::provider(&Data::default(), &vendor(), None)
            .operation()
            .is_err()
    );
}

#[test]
fn profile_limits_fit_nonstandard_caps_and_hidden_fields_are_not_sent() {
    let options: Options = serde_json::from_value(json!({"maximums":{"cpu":5}})).unwrap();
    let mut form = Editor::profile(&vendor(), &account(), None, &options);
    assert_eq!(
        saved(&form),
        json!({"provider":"daytona","accountId":"abc","name":"Sandbox","values":{"platform":"linux","cpu":5.0,"pauseAfter":"30"}})
    );
    form.draft
        .insert("platform".into(), Value::Text("win32".into()));
    assert_eq!(
        saved(&form)["values"],
        json!({"platform":"win32","pauseAfter":"30"})
    );
}

#[test]
fn follow_up_choice_preserves_the_secret_and_sends_selected_team() {
    let mut vendor = vendor();
    let choice: Field = serde_json::from_value(
        json!({"key":"teamId","label":"Team","type":"choice","required":false}),
    )
    .unwrap();
    vendor.account_fields.push(choice);
    let mut form = Editor::provider(&Data::default(), &vendor, None);
    form.draft
        .insert("apiKey".into(), Value::Text("value".into()));
    assert!(!form.fields[1].visible(&form.draft));
    form.offer(serde_json::from_value(json!({"key":"teamId","label":"Team","type":"choice","required":true,"choices":[{"value":"a","label":"Team A"}]})).unwrap());
    assert!(form.operation().is_err());
    form.draft.insert("teamId".into(), Value::Text("a".into()));
    assert_eq!(
        saved(&form)["values"],
        json!({"apiKey":"value","teamId":"a"})
    );
}

#[test]
fn lifecycle_depends_on_both_power_and_state() {
    use Lifecycle::*;
    let base = json!({"id":"a","provider":"daytona","projectId":"p","profileId":"profile","name":"Sandbox","createdAt":"2026-01-01T00:00:00Z","state":"ready"});
    for (patch, expected) in [
        (json!({}), vec![Pause, Destroy]),
        (json!({"provider":"tart"}), vec![Destroy]),
        (json!({"power":"paused"}), vec![Wake, Destroy]),
        (json!({"power":"waking"}), vec![Destroy]),
        (json!({"state":"failed"}), vec![Retry, Destroy]),
        (json!({"state":"destroying"}), vec![]),
        (json!({"state":"archived","keptInCloud":true}), vec![]),
        (
            json!({"state":"archived","keptInCloud":true,"cloudRecovery":true}),
            vec![],
        ),
        (
            json!({"state":"archived","keptInCloud":true,"cloudRecovery":true,"workspaceId":"w"}),
            vec![Restore],
        ),
        (json!({"createdOn":"other-mac"}), vec![Destroy]),
        (json!({"power":"unrecognized"}), vec![]),
        (json!({"state":"future"}), vec![]),
    ] {
        let mut current = base.clone();
        current
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let sandbox: Sandbox = serde_json::from_value(current).unwrap();
        assert!(sandbox.actions() == expected, "{patch}");
    }
}

#[test]
fn launch_preserves_the_selected_project_source_even_before_cloud_sync() {
    let mut data = Data::default();
    data.catalog.vendors.providers.push(vendor());
    data.catalog.accounts.push(account());
    data.catalog.profiles.push(
        serde_json::from_value(json!({
            "id":"profile","provider":"daytona","name":"Linux","accountId":"abc","values":{}
        }))
        .unwrap(),
    );
    let projects = serde_json::from_value(json!([
        {"id":"one","name":"App","repoUrl":"https://example.invalid/app.git"},
        {"id":"two","name":"Playground","isScratch":true}
    ]))
    .unwrap();
    let mut form = Editor::launch(&data, projects, Some("profile"));
    for (id, expected) in [
        (
            "one",
            json!({"profileId":"profile","projectId":"one","projectName":"App","repoUrl":"https://example.invalid/app.git"}),
        ),
        (
            "two",
            json!({"profileId":"profile","projectId":"two","projectName":"Playground"}),
        ),
    ] {
        form.draft
            .insert("projectId".into(), Value::Text(id.into()));
        let Ok(Operation::Create(request)) = form.operation() else {
            panic!("expected a launch")
        };
        assert_eq!(serde_json::to_value(request).unwrap(), expected);
    }
}
