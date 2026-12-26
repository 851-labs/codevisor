use super::*;

#[test]
fn a_profile_selected_before_machine_approval_cannot_reserve_after_relaunch() {
    let mut plan: Plan = serde_json::from_value(serde_json::json!({
        "profile":"profile", "provider":"tart", "channel":"stable", "requires_review":true
    }))
    .unwrap();
    assert!(plan.request("project", None).is_err());
    assert!(plan.reservation.is_none());
    let mut restored: Plan = serde_json::from_slice(&serde_json::to_vec(&plan).unwrap()).unwrap();
    assert!(restored.request("project", None).is_err());
    let mut approved = plan.choice.plan("stable", Some("signed-in".into()));
    assert!(approved.request("project", None).is_ok());
}

#[test]
fn a_restored_reservation_reuses_the_same_sandbox_and_rejects_a_changed_project() {
    let mut plan = Choice {
        profile: "p".into(),
        account: Some("account".into()),
        host: None,
        provider: "cloud".into(),
    }
    .plan("alpha", Some("first".into()));
    let request = plan.request("project", Some("agent".into())).unwrap();
    let mut restored: Plan = serde_json::from_slice(&serde_json::to_vec(&plan).unwrap()).unwrap();
    assert_eq!(restored.request("project", None).unwrap(), request);
    assert!(restored.request("other", None).is_err());
    let next = restored.request("project", Some("new".into())).unwrap();
    assert_eq!(next.sandbox_id, request.sandbox_id);
    assert_eq!(next.release_channel, "alpha");
    assert_eq!(next.harness_id.as_deref(), Some("new"));
}
