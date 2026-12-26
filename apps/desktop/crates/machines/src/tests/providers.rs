use super::{account, saved, vendor};
use crate::{
    api::Data,
    editor::Editor,
    fields::{Options, Value},
};
use serde_json::{from_value, json};

#[test]
fn provider_options_never_target_the_local_profile_name() {
    let options: Options = from_value(json!({"choices":{
        "name":[{"value":"remote","label":"Remote"}]
    }}))
    .unwrap();
    let mut editor = Editor::profile(&vendor(), &account(), None, &options);
    editor
        .draft
        .insert("name".into(), Value::Text("My custom name".into()));
    assert!(editor.fields[0].text_input());
    assert_eq!(saved(&editor)["name"], "My custom name");
}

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

fn orchard_profile() -> (
    crate::catalog::Vendor,
    crate::catalog::Account,
    crate::catalog::Profile,
) {
    let mut definition = vendor();
    definition.id = "tart-orchard".into();
    definition.profile_fields = from_value(json!([
        {"key":"password","label":"Password","section":"advanced","type":"string","required":false,"default":"admin"},
        {"key":"cpu","label":"CPUs","type":"number","required":false,"default":4}
    ])).unwrap();
    let mut owner = account();
    owner.provider = definition.id.clone();
    let profile = from_value(json!({
        "id":"settings","name":"Studio","provider":"tart-orchard","accountId":"abc",
        "values":{"password":"custom-value","cpu":4}
    }))
    .unwrap();
    (definition, owner, profile)
}

#[test]
fn changing_an_orchard_profile_keeps_the_password_out_of_the_input_and_in_the_request() {
    let (vendor, account, profile) = orchard_profile();
    let mut form = Editor::profile(&vendor, &account, Some(&profile), &Options::default());
    assert!(form.text("password").is_empty());
    assert!(!form.dirty());
    form.draft.insert("cpu".into(), Value::Number(8.));
    let request = saved(&form);
    assert_eq!(
        request,
        json!({"accountId":"abc","name":"Studio","provider":"tart-orchard",
        "values":{"password":"custom-value","cpu":8.0}})
    );
    assert!(form.saved_secret("password"));
    form.draft
        .insert("password".into(), Value::Text("replacement".into()));
    assert_eq!(saved(&form)["values"]["password"], "replacement");
    form.draft
        .insert("password".into(), Value::Text(" ".into()));
    assert_eq!(saved(&form)["values"]["password"], "custom-value");
}

#[test]
fn new_profiles_and_secret_definitions_never_inherit_a_password() {
    let (mut vendor, account, profile) = orchard_profile();
    let new = Editor::profile(&vendor, &account, None, &Options::default());
    assert!(new.text("password").is_empty());
    assert!(!new.saved_secret("password"));
    assert!(saved(&new)["values"].get("password").is_none());
    vendor.profile_fields[0].kind = crate::fields::Kind::Secret;
    let form = Editor::profile(&vendor, &account, Some(&profile), &Options::default());
    assert!(form.text("password").is_empty());
    assert!(!form.saved_secret("password"));
    assert!(saved(&form)["values"].get("password").is_none());
}

#[test]
fn a_delayed_profile_save_uses_the_confirmed_value_for_the_next_edit() {
    let (vendor, account, mut profile) = orchard_profile();
    let mut form = Editor::profile(&vendor, &account, Some(&profile), &Options::default());
    form.draft
        .insert("password".into(), Value::Text("replacement".into()));
    let Ok(crate::operation::Operation::Save(write)) = form.operation() else {
        panic!()
    };
    let original = write.password.as_ref().unwrap();
    assert!(original.current(std::slice::from_ref(&profile)));
    assert!(!original.confirmed(&write, &profile));
    let submitted = form.draft.clone();
    form.draft
        .insert("password".into(), Value::Text(String::new()));
    form.draft
        .insert("name".into(), Value::Text("New name".into()));
    profile
        .values
        .insert("password".into(), Value::Text("replacement".into()));
    assert!(original.confirmed(&write, &profile));
    assert!(!original.current(std::slice::from_ref(&profile)));
    form.did_save(submitted, &profile);
    assert!(form.dirty());
    let next = saved(&form);
    assert_eq!(next["values"]["password"], "replacement");
    assert_eq!(next["name"], "New name");
}

#[test]
fn an_orchard_password_cannot_follow_an_ambiguous_or_superseded_profile() {
    let (vendor, account, profile) = orchard_profile();
    let form = Editor::profile(&vendor, &account, Some(&profile), &Options::default());
    let Ok(crate::operation::Operation::Save(write)) = form.operation() else {
        panic!()
    };
    let original = write.password.as_ref().unwrap();
    assert!(!original.current(&[]));
    assert!(!original.current(&[profile.clone(), profile.clone()]));
    for change in [
        |p: &mut crate::catalog::Profile| p.id = "new".into(),
        |p: &mut crate::catalog::Profile| p.provider = "another".into(),
        |p: &mut crate::catalog::Profile| p.source = crate::sandbox_api::Source::Cloud,
        |p: &mut crate::catalog::Profile| p.account_id = Some("other".into()),
    ] {
        let mut changed = profile.clone();
        change(&mut changed);
        assert!(!original.current(std::slice::from_ref(&changed)));
        assert!(!original.confirmed(&write, &changed));
    }
}

#[test]
fn the_menu_shows_the_unit_price_and_the_total_uses_the_gpu_count() {
    let mut choice = crate::fields::Choice::new("card", "GPU");
    choice.price = Some(0.89);
    assert_eq!(choice.title(), "GPU · $0.89/hr");
    assert_eq!(choice.hourly_cost(2), Some(1.78));
    assert_eq!(choice.hourly_cost(0), None);
    for bad in [-1., f64::NAN, f64::INFINITY, f64::MAX] {
        choice.price = Some(bad);
        assert!(choice.hourly_cost(2).is_none());
    }
    choice.price = None;
    assert_eq!(choice.title(), "GPU");
    assert!(choice.hourly_cost(8).is_none());
}

#[test]
fn late_provider_choices_keep_typed_fields_and_provider_errors() {
    let mut vendor = vendor();
    vendor.id = "runpod".into();
    vendor.profile_fields = from_value(json!([
        {"key":"gpu","label":"GPU","type":"string","required":true},
        {"key":"gpuCount","label":"Count","type":"number","required":true,"default":2,"steps":[1,2,4]}
    ])).unwrap();
    let mut account = account();
    account.provider.clone_from(&vendor.id);
    let mut editor = Editor::profile(&vendor, &account, None, &Options::default());
    editor
        .draft
        .insert("name".into(), Value::Text("Custom".into()));
    editor.draft.insert("gpu".into(), Value::Text("a".into()));
    editor.refuse(crate::fields::Invalid::at("gpu", "Choose another GPU"));
    editor.advanced = true;
    let revision = editor.choices_revision.clone();
    let options = from_value(json!({"choices":{
        "gpu":[{"value":"b","label":"New","hourlyRateUSD":2.5}]
    }}))
    .unwrap();
    editor.fit_profile(&vendor, None, &options);
    assert!(!std::rc::Rc::ptr_eq(&revision, &editor.choices_revision));
    assert!(editor.advanced);
    assert_eq!(editor.invalid.as_ref().unwrap().key, "gpu");
    assert_eq!(saved(&editor)["name"], "Custom");
    assert_eq!(saved(&editor)["values"]["gpu"], "a");
    assert_eq!(editor.fields[1].choices.as_ref().unwrap().len(), 2);
    editor.draft.insert("gpu".into(), Value::Text("b".into()));
    assert_eq!(editor.gpu_cost(), Some(5.));
    let changed = from_value(json!({"choices":{
        "gpu":[{"value":"b","label":"New","hourlyRateUSD":3.0}]
    }}))
    .unwrap();
    editor.fit_profile(&vendor, None, &changed);
    assert_eq!(editor.fields[1].choices.as_ref().unwrap().len(), 1);
    assert_eq!(editor.gpu_cost(), Some(6.));
    editor.fit_profile(&vendor, None, &Options::default());
    assert!(editor.fields[1].text_input());
    assert_eq!(saved(&editor)["values"]["gpu"], "b");
}

#[test]
fn updated_limits_do_not_autosave_an_untouched_profile_or_drop_a_real_edit() {
    let vendor = vendor();
    let profile = from_value(json!({
        "id":"settings","name":"Studio","provider":"daytona","accountId":"abc",
        "values":{"cpu":8,"platform":"linux"}
    }))
    .unwrap();
    let mut form = Editor::profile(&vendor, &account(), Some(&profile), &Options::default());
    let lower = from_value(json!({"maximums":{"cpu":5}})).unwrap();
    form.fit_profile(&vendor, Some(&profile), &lower);
    assert_eq!(form.text("cpu"), "5");
    assert!(!form.dirty());
    form.fit_profile(&vendor, Some(&profile), &Options::default());
    assert_eq!(form.text("cpu"), "8");
    assert!(!form.dirty());
    form.draft.insert("cpu".into(), Value::Number(2.));
    form.fit_profile(&vendor, Some(&profile), &lower);
    assert_eq!(form.text("cpu"), "2");
    assert!(form.dirty());
    form.draft.insert("cpu".into(), Value::Number(5.));
    assert!(!form.dirty());
}

#[test]
fn profile_choice_reloads_do_not_reveal_or_discard_passwords() {
    let (vendor, account, profile) = orchard_profile();
    let mut form = Editor::profile(&vendor, &account, Some(&profile), &Options::default());
    let choices = from_value(json!({"choices":{
        "password":[{"value":"remote","label":"Bad choice"}]
    }}))
    .unwrap();
    form.fit_profile(&vendor, Some(&profile), &choices);
    assert!(form.text("password").is_empty());
    assert!(!form.dirty());
    assert_eq!(saved(&form)["values"]["password"], "custom-value");
    form.draft
        .insert("password".into(), Value::Text("typed".into()));
    form.fit_profile(&vendor, Some(&profile), &choices);
    assert!(form.fields[1].text_input());
    assert_eq!(saved(&form)["values"]["password"], "typed");
    assert!(form.dirty());
}
