use super::{account, saved, vendor};
use crate::{
    api::Data,
    editor::Editor,
    fields::{Options, Value},
};
use serde_json::{from_value, json};

#[test]
fn a_new_team_offer_replaces_an_invalid_previous_selection_with_a_valid_default() {
    let mut vendor = vendor();
    vendor.account_fields.push(
        from_value(json!({
            "key":"teamId", "label":"Team", "type":"choice", "required":false
        }))
        .unwrap(),
    );
    let mut account = account();
    account
        .values
        .insert("teamId".into(), Value::Text("old".into()));
    let mut editor = Editor::provider(&Data::default(), &vendor, Some(&account));
    editor.offer(
        from_value(json!({
            "key":"teamId","label":"Team","type":"choice","required":true,
            "choices":[{"value":"first","label":"First"},{"value":"second","label":"Second"}],
            "default":"second"
        }))
        .unwrap(),
    );
    assert_eq!(editor.text("teamId"), "second");
    assert_eq!(saved(&editor)["values"], json!({"teamId":"second"}));
}

#[test]
fn saved_password_fields_are_never_echoed_or_sent_even_on_an_older_definition() {
    let mut vendor = vendor();
    vendor.account_fields.push(
        from_value(json!({
            "key":"password", "label":"Password", "type":"string", "required":true
        }))
        .unwrap(),
    );
    let mut account = account();
    account
        .values
        .insert("password".into(), Value::Text("masked".into()));
    account.secrets_set.push("password".into());
    let editor = Editor::provider(&Data::default(), &vendor, Some(&account));
    assert!(editor.text("password").is_empty());
    assert_eq!(saved(&editor)["values"], json!({}));
}

#[test]
fn gpu_choices_include_the_saved_model_and_price_for_the_selected_count() {
    let mut vendor = vendor();
    vendor.id = "runpod".into();
    vendor.profile_fields = from_value(json!([
        {"key":"gpu","label":"GPU","type":"string","required":true,"default":"previous"},
        {"key":"gpuCount","label":"Count","type":"number","required":false,"default":2,"steps":[1,2,4]}
    ])).unwrap();
    let options: Options = from_value(json!({"choices":{
        "gpu":[{"value":"offered","label":"Offered","hourlyRateUSD":1.25}]
    }}))
    .unwrap();
    let mut editor = Editor::profile(&vendor, &account(), None, &options);
    assert!(editor.gpu_cost().is_none());
    assert_eq!(saved(&editor)["values"]["gpu"], "previous");
    editor
        .draft
        .insert("gpu".into(), Value::Text("offered".into()));
    assert_eq!(editor.gpu_cost(), Some(2.5));
    assert_eq!(saved(&editor)["values"]["gpuCount"], 2.0);
}
