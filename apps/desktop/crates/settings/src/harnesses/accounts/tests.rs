use super::*;

fn account(id: &str, kind: &str, state: &str) -> Account {
    serde_json::from_value(json!({
        "id": id, "harnessId":"opencode", "profileKind": kind, "label": "Account", "authState": state,
        "isActive": false, "canLogin": true, "canLogout": false
    }))
    .unwrap()
}

fn auth() -> Auth {
    serde_json::from_value(json!({
        "state":"unauthenticated", "accounts":[], "supportsMultipleAccounts":true,
        "loginMethods":[
            {"id":"chatgpt","name":"ChatGPT","kind":"browser"},
            {"id":"chatgptDeviceCode","name":"Use a code","kind":"deviceCode"},
            {"id":"apiKey","name":"API Key","kind":"apiKey"}
        ]
    }))
    .unwrap()
}

#[test]
fn a_stale_machine_report_cannot_start_another_sign_in_after_the_account_is_ready() {
    let mut auth = auth();
    auth.accounts = vec![account("native", "default", "unauthenticated")];
    assert!(auth.machine_sign_in_needed());
    assert!(auth.needs_sign_in());
    auth.accounts[0].auth_state = "expired".into();
    assert!(auth.machine_sign_in_needed());
    assert!(!auth.needs_sign_in());
    auth.accounts[0].auth_state = "authenticated".into();
    assert!(!auth.machine_sign_in_needed());
    auth.accounts.clear();
    for state in ["checking", "authenticated", "notRequired", "unavailable"] {
        auth.state = state.into();
        assert!(!auth.machine_sign_in_needed());
    }
}

#[test]
fn a_method_identifier_cannot_mean_both_browser_and_key_sign_in() {
    let mut auth = auth();
    assert!(auth.validate_methods().is_ok());
    auth.login_methods[2].id = "chatgpt".into();
    assert!(auth.validate_methods().is_err());
    auth.login_methods[2].id = "apiKey".into();
    auth.login_methods[2].kind = "unknown".into();
    assert!(auth.validate_methods().is_err());
}

#[test]
fn remote_codex_offers_device_code_and_key_without_starting_a_loopback_sign_in() {
    let mut auth = auth();
    auth.filter_methods("codex", false);
    assert_eq!(auth.login_methods[0].id, "chatgpt");
    auth.filter_methods("codex", true);
    let ids: Vec<_> = auth
        .login_methods
        .iter()
        .map(|method| method.id.as_str())
        .collect();
    assert_eq!(ids, ["chatgptDeviceCode", "apiKey"]);
}

#[test]
fn sign_in_prefers_an_active_expired_account_and_reuses_an_empty_default_last() {
    let mut auth = auth();
    let mut active = account("active", "managed", "expired");
    active.is_active = true;
    auth.accounts = vec![
        account("default", "default", "unauthenticated"),
        account("other", "managed", "unauthenticated"),
        active,
    ];
    assert_eq!(auth.sign_in_account().unwrap().id, "active");
    auth.accounts[2].auth_state = "authenticated".into();
    assert_eq!(auth.sign_in_account().unwrap().id, "other");
    auth.accounts[1].can_login = false;
    assert_eq!(auth.sign_in_account().unwrap().id, "default");
    auth.accounts[0].organization_id = Some("team".into());
    assert!(!auth.accounts[0].empty_default());
}

#[test]
fn cancellation_only_discards_an_empty_managed_draft_from_this_sign_in() {
    let original = account("draft", "managed", "checking");
    let mut draft = original.clone();
    assert!(draft.is_empty_draft(&original));
    assert!(!account("another", "managed", "checking").is_empty_draft(&original));
    let mut renamed = original.clone();
    renamed.label = "Work".into();
    assert!(!renamed.is_empty_draft(&original));
    draft.auth_state = "unauthenticated".into();
    assert!(draft.is_empty_draft(&original));
    draft.can_logout = true;
    assert!(!draft.is_empty_draft(&original));
    draft.can_logout = false;
    draft.email = Some("member@example.test".into());
    assert!(!draft.is_empty_draft(&original));
    for state in [
        "authenticated",
        "notRequired",
        "expired",
        "error",
        "unavailable",
    ] {
        assert!(!account("draft", "managed", state).is_empty_draft(&original));
    }
    assert!(!account("draft", "default", "unauthenticated").is_empty_draft(&original));
}

#[test]
fn opencode_numbers_generated_profile_labels_without_counting_the_default() {
    let mut profiles = [
        account("default", "default", "notRequired"),
        account("work", "managed", "notRequired"),
        account("new", "managed", "notRequired"),
    ];
    profiles[1].label = "Office".into();
    profiles[2].label = "OpenCode profile a1b2c3".into();
    let names = profiles
        .each_ref()
        .map(|profile| profiles::profile_name(profile, &profiles));
    assert_eq!(names, ["Default Profile", "Office", "Profile 2"]);
}

#[test]
fn a_missing_machine_profile_does_not_fall_back_to_another_accounts_credentials() {
    let mut default = account("native", "default", "authenticated");
    default.is_active = true;
    let profiles = [default, account("work", "managed", "unauthenticated")];
    let active = profiles::Profiles::machine(&profiles, None);
    assert_eq!(active.id(), Some("native"));
    assert!(active.default_selected());
    let work = profiles::Profiles::machine(&profiles, Some("work"));
    assert_eq!(work.id(), Some("work"));
    assert!(!work.default_selected());
    assert_eq!(
        profiles::Profiles::machine(&profiles, Some("deleted")).id(),
        None
    );
    assert_eq!(profiles::Profiles::machine(&[], None).id(), None);
}

#[test]
fn account_actions_are_bound_to_the_harness_and_account_returned_by_the_server() {
    let api = AccountApi::member("opencode", "profile");
    let mut response = account("profile", "managed", "authenticated");
    assert!(api.accepts(&response));
    response.harness_id = "codex".into();
    assert!(!api.accepts(&response));
    assert!(!api.accepts(&account("other", "managed", "authenticated")));
    assert!(!api.accepts(&account("profile", "unknown", "authenticated")));
    assert!(!AccountApi::new("opencode").accepts(&account("..", "managed", "checking")));
}

#[test]
fn setup_only_accepts_the_requested_authenticated_machine_account() {
    let api = AccountApi::machine("claude-code").for_member("work");
    let mut selected = account("work", "managed", "authenticated");
    selected.harness_id = "claude-code".into();
    selected.is_active = true;
    assert!(api.confirms_activation(std::slice::from_ref(&selected)));
    assert!(
        !AccountApi::member("claude-code", "work")
            .confirms_activation(std::slice::from_ref(&selected))
    );
    assert!(
        !AccountApi::machine("claude-code").confirms_activation(std::slice::from_ref(&selected))
    );
    assert!(!api.confirms_activation(&[]));
    assert!(!api.confirms_activation(&[selected.clone(), selected.clone()]));
    let mut other = selected.clone();
    other.id = "personal".into();
    assert!(!api.confirms_activation(std::slice::from_ref(&other)));
    assert!(!api.confirms_activation(&[selected.clone(), other.clone()]));
    other.is_active = false;
    assert!(api.confirms_activation(&[other, selected.clone()]));
    for state in [
        "checking",
        "error",
        "notRequired",
        "expired",
        "unauthenticated",
    ] {
        selected.auth_state = state.into();
        assert!(!api.confirms_activation(std::slice::from_ref(&selected)));
    }
    selected.auth_state = "authenticated".into();
    selected.harness_id = "codex".into();
    assert!(!api.confirms_activation(std::slice::from_ref(&selected)));
}
