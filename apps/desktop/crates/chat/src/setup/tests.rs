use super::model::*;
use desktop_transcript::question::{Request, Setup};
use serde_json::json;

fn request(presentation: &str, options: serde_json::Value) -> Request {
    serde_json::from_value(json!({
        "questionId": "setup-id",
        "questions": [{
            "id": "permissions", "presentation": presentation, "options": options
        }]
    }))
    .unwrap()
}

#[test]
fn remote_setup_only_hands_off_to_the_chat_machine() {
    for (kind, task) in [
        (Setup::Chrome, "connect Chrome"),
        (Setup::ComputerUse, "set up Computer Use"),
    ] {
        let setup = match kind {
            Setup::ComputerUse => Mode::computer(Some("darwin"), true, true),
            Setup::Chrome => Mode::new(kind, true),
        };
        let card = setup.card("Studio");
        assert_eq!(card.detail, format!("Open Codevisor on Studio to {task}."));
        assert_eq!(card.action, None);
        assert!(!setup.watches_chrome());
    }
    assert!(
        Mode::computer(Some("darwin"), false, false)
            .card("Mac")
            .action
            .is_none()
    );
}

#[test]
fn all_chrome_presentations_use_server_install_mode_without_answering_the_prompt() {
    for presentation in [
        "browserExtensionSetup",
        "browserExtensionWaiting",
        "browserExtensionUpdate",
    ] {
        let request = request(presentation, json!([{"label":"Open Extensions"}]));
        let mut setup = Mode::new(request.setup().unwrap(), false);
        assert!(setup.watches_chrome());
        assert_eq!(setup.card("Dev").action, None);
        setup.configure(
            serde_json::from_value(json!({
                "extensionSetupMode":"development","chromeConnected":false
            }))
            .unwrap(),
        );
        let dev = setup.card("Dev");
        assert_eq!(dev.title, "Connect Chrome");
        assert!(dev.detail.contains("on Dev"));
        assert_eq!(dev.action, Some(Action::Extensions));
        setup.configure(
            serde_json::from_value(json!({
                "extensionSetupMode":"webStore","unpackedExtensionInstalled":true
            }))
            .unwrap(),
        );
        let store = setup.card("Dev");
        assert_eq!(store.title, "Add Codevisor to Chrome");
        assert_eq!(store.detail, "Remove the old Codevisor extension first.");
        assert_eq!(store.action, Some(Action::WebStore));
        assert!(permission_answer(&request, true).is_none());
    }
}

#[test]
fn only_confirmed_computer_use_returns_the_requested_permission_answer() {
    let setup = Mode::computer(Some("darwin"), false, true);
    assert_eq!(setup.card("Studio").action, Some(Action::Permissions));
    assert!(!setup.watches_chrome());
    for (options, expected) in [
        (json!([]), "Continue"),
        (json!([{"label":"Ready"}]), "Ready"),
    ] {
        let request = request("computerUsePermissions", options);
        assert!(permission_answer(&request, false).is_none());
        assert_eq!(
            serde_json::to_value(permission_answer(&request, true)).unwrap(),
            json!({"permissions":{"answers":[expected]}})
        );
    }
}

#[test]
fn unavailable_or_already_connected_chrome_does_not_offer_installation() {
    for config in [
        json!({"extensionSetupMode":"webStore","chromeConnected":true}),
        json!({"extensionSetupMode":"development","chromeAvailable":false}),
        json!({"extensionSetupMode":"development","extensionFlowSupported":false}),
    ] {
        let mut setup = Mode::new(Setup::Chrome, false);
        setup.configure(serde_json::from_value(config).unwrap());
        assert_eq!(setup.card("Studio").action, None);
    }
}

#[test]
fn computer_use_waits_for_the_host_before_offering_local_privacy_links() {
    let loading = Mode::new(Setup::ComputerUse, false);
    assert_eq!(loading.card("Connecting").action, None);
    assert_eq!(
        Mode::computer(None, false, true).card("Offline").action,
        Some(Action::CheckHost)
    );
    for platform in ["linux", "win32"] {
        assert_eq!(
            Mode::computer(Some(platform), false, true)
                .card("Other")
                .action,
            None
        );
    }
}

#[test]
fn computer_use_cannot_consent_to_an_unrelated_question() {
    let valid = request("computerUsePermissions", json!([{"label":"Continue"}]));
    let other = request("other", json!([])).questions.remove(0);
    for position in 0..2 {
        let mut mixed = valid.clone();
        mixed.questions.insert(position, other.clone());
        assert!(permission_answer(&mixed, true).is_none());
    }
}

#[test]
fn computer_use_rejects_ambiguous_or_sensitive_choices() {
    let mut valid = request("computerUsePermissions", json!([{"label":"Continue"}]));
    let mut extra = valid.clone();
    extra.questions[0]
        .options
        .push(valid.questions[0].options[0].clone());
    assert!(permission_answer(&extra, true).is_none());
    valid.questions[0].is_secret = true;
    assert!(permission_answer(&valid, true).is_none());
}
