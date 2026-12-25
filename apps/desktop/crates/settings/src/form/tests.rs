use super::*;

fn form() -> Form {
    Form::new("Test", "Save", |_| Ok(Action::new(|_, _| {})))
}

fn values(form: &Form) -> Values {
    form.collect(|field| field.value.clone())
}

#[test]
fn switching_transport_excludes_saved_credentials_in_nested_conditional_fields() {
    let mut form = form()
        .field(
            Field::new("transport", "Transport")
                .choice(vec![
                    ("stdio".into(), "Command".into()),
                    ("http".into(), "HTTP".into()),
                ])
                .initial("http"),
        )
        .field(
            Field::new("auth", "Authorization")
                .initial("oauth")
                .when("transport", "http", true),
        )
        .field(
            Field::new("secret", "Client Secret")
                .secret()
                .initial("fixture")
                .when("auth", "oauth", true),
        )
        .field(
            Field::new("extra", "Optional")
                .required()
                .when("auth", "none", false),
        );
    let http = values(&form);
    assert_eq!(http.text("secret"), "fixture");
    assert!(form.action(&http).is_err());
    form.select("transport", "stdio");
    let command = values(&form);
    assert_eq!(command.0.len(), 1);
    assert!(form.action(&command).is_ok());
    form.select("transport", "unknown");
    assert_eq!(values(&form).text("transport"), "stdio");
    form.select("transport", "http");
    assert_eq!(values(&form).text("secret"), "fixture");
}

#[test]
fn changing_steps_retains_drafts_and_validates_only_the_active_step() {
    let form = form()
        .field(
            Field::new("email", "Email")
                .required()
                .initial("user@example.test"),
        )
        .field(Field::new("key", "Key").secret().required())
        .field(Field::new("hint", "Already installed").info("Always skip"))
        .field(Field::new("button", "Optional").button("Visit", Action::new(|_, _| {})))
        .step(vec!["email".into()]);
    let first = values(&form);
    assert!(form.action(&first).is_ok());
    assert_eq!(first.0.len(), 2);
    let form = form.step(vec!["key".into()]);
    let second = values(&form);
    assert_eq!(second.text("email"), "user@example.test");
    assert!(form.action(&second).is_err());
}

#[test]
fn generated_values_are_submitted_but_inactive_or_cyclic_fields_are_not() {
    let form = form()
        .field(Field::new("generated", "Generated").generated("fixture".into()))
        .field(
            Field::new("hidden", "Hidden")
                .generated("not-sent".into())
                .when("missing", "on", true),
        )
        .field(Field::new("a", "A").initial("1").when("b", "2", true))
        .field(Field::new("b", "B").initial("2").when("a", "1", true));
    assert_eq!(
        values(&form).0,
        [("generated".to_owned(), "fixture".to_owned())].into()
    );
}

#[test]
fn select_all_only_reflects_importable_checkboxes() {
    let form = form().field(Field::new("added", "Exists").info("Already added"));
    assert!(form.selection_action().is_none());
    let form = form.field(Field::new("new", "New").checkbox(true));
    assert_eq!(form.selection_action().unwrap().0, "Deselect All");
    let form = form.field(Field::new("next", "Another").checkbox(false));
    assert_eq!(form.selection_action().unwrap().0, "Select All");
}

#[test]
fn reviewing_a_previous_version_only_submits_the_edited_document() {
    let form = form()
        .field(
            Field::new("current", "Current version")
                .preview_area(120.)
                .initial("remote"),
        )
        .field(
            Field::new("content", "Your edits")
                .area(120.)
                .initial("local"),
        );
    let submitted = values(&form);
    assert_eq!(submitted.raw("content"), "local");
    assert!(!submitted.0.contains_key("current"));
}
