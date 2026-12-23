use super::*;
#[test]
fn identity_edits_do_not_reset_the_session_or_its_projects() {
    let bot: Bot = serde_json::from_value(json!({
        "id": "a/b",
        "name": "Original",
        "sessionId": "s",
        "workspaceId": "w",
        "harnessId": "cli",
        "createdAt": "2026-01-01"
    }))
    .unwrap();
    let look = json!({"color":"mint","hat":"none","eyewear":"none","hatColor":"auto","eyewearColor":"auto"});
    let mascot = serde_json::from_value(look.clone()).unwrap();
    let id = Uuid::from_u128(27);
    let Request::Patch(path, body) = Target::Edit(bot.clone())
        .request(id, "  New  ", &mascot, None, true, None)
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(path, "/v1/bots/a%2Fb");
    assert_eq!(body, json!({"name":"New","mascot":look}));
    assert!(
        Target::Edit(bot.clone())
            .request(id, "New", &mascot, None, true, Some("other"))
            .is_err()
    );
    let cap: Capability = serde_json::from_value(json!({
        "harness": {"id": "cli", "name": "CLI"},
        "configOptions": [
            {
                "id": "model",
                "name": "Model",
                "category": "model",
                "currentValue": "m",
                "options": [{"value": "m", "name": "M"}]
            }
        ]
    }))
    .unwrap();
    let fork = Target::Fork(bot);
    let Request::Post(path, body) = fork
        .request(id, &fork.name(), &mascot, Some(&cap), false, Some("other"))
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(path, "/v1/bots/a%2Fb/fork");
    assert_eq!(
        body,
        json!({"id":id,"name":"Original (fork)","harnessId":"cli","configSelections":{"model":"m"},"moveAgents":false,"mascot":look,"toMachine":"other"})
    );
    let Request::Post(path, body) = Target::Create
        .request(id, "First", &mascot, Some(&cap), true, None)
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(path, "/v1/bots");
    assert!(
        Target::Create
            .request(id, "First", &mascot, Some(&cap), true, Some("other"))
            .is_err()
    );
    assert_eq!(
        body,
        json!({"id":id,"name":"First","harnessId":"cli","configSelections":{"model":"m"},"projectIds":[],"symbolName":"sparkles","mascot":look})
    );
    assert!(
        Target::Create
            .request(id, "  ", &mascot, Some(&cap), true, None)
            .is_err()
    );
    assert!(
        Target::Create
            .request(id, "First", &mascot, None, true, None)
            .is_err()
    );
}
