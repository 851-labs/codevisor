use super::*;
use serde_json::json;

fn summary() -> Entry {
    let bot: Bot = serde_json::from_value(json!({
        "id":"helper", "sessionId":"chat", "workspaceId":"workspace", "projectId":"home",
        "serverId":"mac","name":"Helper","symbolName":"star","harnessId":"muse-code",
        "projects":[{"projectId":"extra","folderName":"private","path":"/secret"}],
        "isArchived":true,"createdAt":"2026-11-24T12:00:00.000Z",
        "latestBotMessage":{"text":"sensitive"}
    }))
    .unwrap();
    Entry::from(&bot)
}

fn list() -> SavedBots {
    SavedBots {
        server: "mac".into(),
        installation: "one".into(),
        name: "Studio".into(),
        entries: vec![summary()].into(),
        connect: None,
    }
}

#[test]
fn offline_entries_are_limited_to_display_and_identity() {
    assert_eq!(
        serde_json::to_value(summary()).unwrap(),
        json!({
            "id":"helper","session":"chat","workspace":"workspace","project":"home",
            "name":"Helper","symbol":"star","archived":true
        })
    );
}

#[test]
fn live_lists_even_when_empty_supersede_saved_rows() {
    let list = list();
    let machine = desktop_core::navigation::Machine {
        id: list.server.clone(),
        machine_id: Some(list.installation.clone()),
        name: "Studio".into(),
        platform: "macos".into(),
        version: "1".into(),
        icon: None,
        features: Vec::new(),
    };
    let other = desktop_core::navigation::Machine {
        id: "peer".into(),
        ..machine.clone()
    };
    let replaced = desktop_core::navigation::Machine {
        machine_id: Some("two".into()),
        ..machine.clone()
    };
    for status in [Status::Pending, Status::Failed("offline".into())] {
        assert!(list.waiting(&machine, &status));
        assert!(!list.waiting(&replaced, &status));
        assert!(!list.waiting(&other, &status));
    }
    for status in [Status::Ready, Status::Checking, Status::SectionsUnavailable] {
        assert!(!list.waiting(&machine, &status));
    }
}

#[test]
fn collisions_and_unqualified_identities_are_rejected_when_loading_from_disk() {
    let mut list = list();
    assert!(list.valid());
    let a = summary();
    let b = Entry {
        id: "two".into(),
        workspace: "other".into(),
        session: "second".into(),
        ..summary()
    };
    list.entries = vec![a.clone(), b.clone()].into();
    assert!(list.valid());
    for entry in [
        Entry {
            id: "HELPER".into(),
            ..b.clone()
        },
        Entry {
            workspace: "workspace".into(),
            ..b.clone()
        },
        Entry {
            session: "CHAT".into(),
            ..b.clone()
        },
        Entry {
            project: "../other".into(),
            ..b
        },
    ] {
        list.entries = vec![a.clone(), entry].into();
        assert!(!list.valid());
    }
}
