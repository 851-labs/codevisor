use super::*;
use crate::profile::sidebar::{Owner, Route, Selections};
use desktop_account::{MachineAccess, MachineLabel};
use desktop_core::{Client, navigation::Machine};
use desktop_projects::defaults::Endpoint;
use serde_json::{Value, json};

fn access() -> MachineAccess {
    MachineAccess {
        local_device_id: Some("home".into()),
        verified_keys: [("peer".into(), "key".into())].into(),
        labels: [(
            "peer".into(),
            MachineLabel {
                name: "Remote Linux".into(),
                server: Some("server".into()),
                icon: None,
            },
        )]
        .into(),
        ..Default::default()
    }
}

fn fleet(access: &MachineAccess) -> Fleet<'_> {
    Fleet {
        account: "scope",
        access,
        online: vec![],
    }
}

fn peer(access: &MachineAccess, instance: &str) -> (Scope, Endpoint) {
    let machine: Machine = serde_json::from_value(json!({
        "id":"server", "machineId":instance, "name":"Remote Linux", "version":"dev", "platform":"linux"
    })).unwrap();
    let owner = Owner::new(
        &machine,
        Route::Relay {
            account: "scope".into(),
            device: "peer".into(),
        },
    );
    (
        Scope::verified("scope", &owner, "peer", access).unwrap(),
        (machine, Client::new("http://127.0.0.1:1234", None).unwrap()),
    )
}

fn raw(id: &str) -> Value {
    json!({"id":id,"projectId":"p","createdAt":"2026-01-02","name":"Sailboat","isArchived":false,
        "handle":"test","serverId":"server","rootDirectory":"/do/not/save"})
}

fn archived(id: &str, when: &str) -> Value {
    let mut ws = raw(id);
    ws["isArchived"] = json!(true);
    ws["archivedAt"] = json!(when);
    ws["mainSessionId"] = json!("original-chat");
    ws
}

#[test]
fn archive_only_peer_survives_restart_without_exposing_active_results_or_chat_content() {
    let access = access();
    let index = saved(&access, &navigation(vec![archived("past", "2026-04-02")]));
    let data = serde_json::to_string(&index).unwrap();
    let restored: Index = serde_json::from_str(&data).unwrap();
    let offers = restored.offers(&fleet(&access));
    assert_eq!(offers.len(), 1);
    assert!(offers[0].rows().is_empty());
    assert_eq!(offers[0].requests().count(), 0);
    assert!(data.contains("Sailboat"));
    for excluded in ["Session text", "/do/not/save", "Private bot"] {
        assert!(!data.contains(excluded));
    }
}

fn navigation(rows: Vec<Value>) -> Navigation {
    serde_json::from_value(json!({"eventCursor":3,"workspaces":rows,"panes":[], "checkouts":[],
        "projects":[{"id":"p","name":"Harbor","locations":[]},{"id":"bot","name":"Private bot","locations":[],"isBot":true}],
        "sessions":[{"id":"secret","title":"Session text","harnessId":"h","projectId":"p","createdAt":"now"}]
    })).unwrap()
}

fn saved(access: &MachineAccess, nav: &Navigation) -> Index {
    let mut index = Index::default();
    let mut active = fleet(access);
    let route = peer(access, "installation");
    let connection = route.1.1.connection_id();
    active.online.push(route);
    index.observe(&active, connection, nav, |ws| ws.id != "hidden");
    assert!(index.offers(&active).is_empty());
    index
}

impl Offer {
    pub(crate) fn archive_fixture(id: &str, when: &str) -> Self {
        Self::archived_list(&[id], when)
    }

    pub(crate) fn archived_list(ids: &[&str], when: &str) -> Self {
        let access = access();
        let nav = navigation(ids.iter().map(|id| archived(id, when)).collect());
        saved(&access, &nav).offers(&fleet(&access)).pop().unwrap()
    }

    pub(crate) fn fixture(
        ids: &[&str],
        prefs: &mut crate::profile::Preferences,
        repo: Option<&str>,
    ) -> Self {
        let access = access();
        let nav = navigation(ids.iter().map(|id| raw(id)).collect());
        let index = saved(&access, &nav);
        let mut active = fleet(&access);
        if let Some(repo) = repo {
            let route = peer(&access, "installation");
            let connection = route.1.1.connection_id();
            active.online.push(route);
            let project = serde_json::from_value(json!({
                "id":"p","name":"Harbor","createdAt":"2026-01-01","repoKey":repo,
                "locations":[{"serverId":"server","projectId":"p","id":"folder","folderPath":"/app","isGitRepository":true}]
            })).unwrap();
            let inventory = desktop_projects::defaults::Inventory::collect(
                "server",
                &[project],
                &Default::default(),
            );
            prefs
                .shared_projects
                .observe(&active, connection, inventory);
            active.online.clear();
        }
        index.offers(&active).pop().unwrap()
    }

    pub(crate) fn pin(&self, prefs: &mut crate::profile::Preferences, id: &str) {
        prefs
            .servers
            .entry(self.list.scope.owner().state_key())
            .or_default()
            .pinned
            .insert(id.into());
    }
}

#[test]
fn workspace_search_survives_restart_and_requires_a_live_registration() {
    let mut access = access();
    let sidebar = Selections {
        workspace_search_v1: saved(&access, &navigation(vec![raw("ws")])),
        ..Default::default()
    };
    let text = serde_json::to_string(&sidebar).unwrap();
    for omitted in [
        "Session text",
        "Private bot",
        "/do/not/save",
        "Remote Linux",
        "127.0.0.1",
    ] {
        assert!(!text.contains(omitted));
    }
    let mut restored: Selections = serde_json::from_str(&text).unwrap();
    let index = &restored.workspace_search_v1;
    let result = index.offers(&fleet(&access));
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].machine, "Remote Linux");
    assert!(!result[0].connectable);
    let request = result[0].requests().next().unwrap();
    assert_eq!(request.row().title, "Sailboat");
    assert_eq!(request.row().project_name, "Harbor");
    assert_eq!(request.device(), "peer");
    access.connectable.insert("peer".into());
    assert!(index.offers(&fleet(&access))[0].connectable);
    access.labels.clear();
    assert!(index.offers(&fleet(&access)).is_empty());
    restored.signed_out();
    assert!(restored.workspace_search_v1.is_empty());
    assert!(
        !serde_json::to_string(&restored)
            .unwrap()
            .contains("Sailboat")
    );
}

#[test]
fn workspace_search_rejects_bots_archives_hidden_foreign_and_ambiguous_rows() {
    let access = access();
    let mut rows = vec![
        raw("visible"),
        raw("hidden"),
        raw("Dupe"),
        raw("dupe"),
        raw(""),
    ];
    for (field, value) in [
        ("serverId", json!("other")),
        ("projectId", json!("bot")),
        ("projectId", json!("missing")),
        ("isArchived", json!(true)),
        ("createdAt", json!("")),
    ] {
        let mut ws = raw(&format!("row-{}", rows.len()));
        ws[field] = value;
        rows.push(ws);
    }
    let index = saved(&access, &navigation(rows));
    let result = index.offers(&fleet(&access));
    let rows = result[0]
        .requests()
        .map(|request| request.row().id.clone())
        .collect::<Vec<_>>();
    assert_eq!(rows, ["visible"]);
}

#[test]
fn workspace_search_rechecks_installation_account_server_pin_and_disappearance() {
    let access = access();
    let saved = saved(&access, &navigation(vec![raw("ws")]));
    let mut other = fleet(&access);
    other.account = "other";
    let mut index = saved.clone();
    index.reconcile(&other);
    assert!(index.is_empty());
    for mutate in [
        |a: &mut MachineAccess| {
            a.changed_keys.insert("peer".into());
        },
        |a: &mut MachineAccess| {
            a.verified_keys.insert("peer".into(), "new".into());
        },
        |a: &mut MachineAccess| {
            a.local_device_id = Some("peer".into());
        },
        |a: &mut MachineAccess| {
            a.labels.get_mut("peer").unwrap().server = Some("elsewhere".into());
        },
    ] {
        let mut changed = access.clone();
        mutate(&mut changed);
        let mut index = saved.clone();
        let active = fleet(&changed);
        assert!(index.offers(&active).is_empty());
        index.reconcile(&active);
        assert!(index.is_empty());
    }
    let mut replacement = fleet(&access);
    replacement.online.push(peer(&access, "new"));
    let mut index = saved.clone();
    assert!(index.offers(&replacement).is_empty());
    index.reconcile(&replacement);
    assert!(index.is_empty());
    let mut gone = saved.clone();
    gone.forget("peer");
    assert!(gone.is_empty());
}

#[test]
fn workspace_search_revalidates_creation_and_project_before_reopening() {
    let access = access();
    let nav = navigation(vec![raw("ws")]);
    let mut index = saved(&access, &nav);
    let request = index.offers(&fleet(&access))[0].requests().next().unwrap();
    let mut active = fleet(&access);
    let host = peer(&access, "installation");
    let connection = host.1.1.connection_id();
    active.online.push(host);
    assert!(request.verified_on(&active, connection));
    assert!(!request.verified_on(&active, peer(&access, "installation").1.1.connection_id()));
    assert!(request.matches(&nav, |_| true));
    assert!(!request.matches(&nav, |_| false));
    assert!(!request.matches(&navigation(vec![raw("ws"), raw("WS")]), |_| true));
    for (field, value) in [
        ("createdAt", json!("later")),
        ("projectId", json!("bot")),
        ("isArchived", json!(true)),
    ] {
        let mut changed = raw("ws");
        changed[field] = value;
        assert!(!request.matches(&navigation(vec![changed]), |_| true));
    }
    index.observe(&active, connection, &Navigation::default(), |_| true);
    assert!(index.is_empty());
}

#[test]
fn workspace_search_bounds_records_and_rejects_invalid_preferences_independently() {
    let access = access();
    let rows = (0..MAX_ROWS + 10).map(|id| raw(&id.to_string())).collect();
    let saved = saved(&access, &navigation(rows));
    assert_eq!(
        saved.offers(&fleet(&access))[0].requests().count(),
        MAX_ROWS
    );
    let parsed: Selections = serde_json::from_value(
        json!({"workspace_search_v1":"old version","fleet":{"mode":"chat"}}),
    )
    .unwrap();
    assert!(parsed.workspace_search_v1.is_empty());
    assert_eq!(parsed.fleet.mode, Some(super::super::Mode::Bots));
}

#[test]
fn workspace_search_forgets_a_missing_pin_only_when_fleet_evidence_is_available() {
    let mut access = access();
    let mut index = saved(&access, &navigation(vec![raw("ws")]));
    access.verified_keys.clear();
    access.labels.clear();
    index.reconcile(&fleet(&access));
    assert!(index.is_empty());
}

#[test]
fn workspace_search_rejects_a_second_registration_during_connection() {
    let mut access = access();
    let index = saved(&access, &navigation(vec![raw("ws")]));
    let request = index.offers(&fleet(&access))[0].requests().next().unwrap();
    access.labels.insert(
        "other".into(),
        MachineLabel {
            server: Some("SERVER".into()),
            name: "Replacement".into(),
            icon: None,
        },
    );
    let mut current = fleet(&access);
    assert!(index.offers(&current).is_empty());
    let owner = peer(&access, "installation");
    let id = owner.1.1.connection_id();
    current.online.push(owner);
    assert!(!request.allowed(&current));
    assert!(!request.verified_on(&current, id));
}

#[test]
fn workspace_search_rejects_oversized_and_duplicate_saved_rows_without_losing_other_preferences() {
    let index = saved(&access(), &navigation(vec![raw("ws")]));
    let original = serde_json::to_value(index).unwrap();
    let mut bad_names = original.clone();
    bad_names[0]["rows"][0]["title"] = json!("X".repeat(101));
    let mut duplicates = original.clone();
    duplicates[0]["rows"]
        .as_array_mut()
        .unwrap()
        .push(original[0]["rows"][0].clone());
    let mut invalid = original.clone();
    invalid[0]["rows"][0]["id"] = json!("  ");
    let too_many = json!(vec![original[0].clone(); MAX_MACHINES + 1]);
    for bad in [bad_names, duplicates, invalid, too_many] {
        let sidebar: Selections =
            serde_json::from_value(json!({"workspace_search_v1":bad,"fleet":{"mode":"chat"}}))
                .unwrap();
        assert!(sidebar.workspace_search_v1.is_empty());
        assert_eq!(sidebar.fleet.mode, Some(super::super::Mode::Bots));
    }
}

#[test]
fn saved_archive_requires_the_original_revision_on_a_verified_peer() {
    let access = access();
    let record = archived("ws", "2026-05-02");
    let saved_archive = Offer::archive_fixture("ws", "2026-05-02");
    let (_, when, request) = saved_archive.archives().next().unwrap();
    assert!(request.archived());
    assert_eq!(when, "2026-05-02");
    let mut live = fleet(&access);
    let host = peer(&access, "installation");
    let connection = host.1.1.connection_id();
    live.online.push(host);
    assert!(request.verified_on(&live, connection));
    assert!(request.matches(&navigation(vec![record.clone()]), |_| true));
    assert!(!request.matches(&navigation(vec![record.clone()]), |_| false));
    assert!(!request.matches(&navigation(vec![record.clone(), raw("WS")]), |_| true));
    for (field, value) in [
        ("isArchived", json!(false)),
        ("serverId", json!("elsewhere")),
        ("projectId", json!("bot")),
        ("createdAt", json!("later")),
        ("archivedAt", json!("2026-05-03")),
        ("mainSessionId", json!("replacement-chat")),
    ] {
        let mut changed = record.clone();
        changed[field] = value;
        assert!(
            !request.matches(&navigation(vec![changed]), |_| true),
            "{field}"
        );
    }
    let mut index = saved(&access, &navigation(vec![record]));
    index.observe(&live, connection, &navigation(vec![raw("ws")]), |_| true);
    let updated = index.offers(&fleet(&access)).pop().unwrap();
    assert_eq!(updated.archives().count(), 0);
    assert!(!request.same_workspace(&updated.requests().next().unwrap()));
    let mut sidebar = Selections {
        workspace_search_v1: saved(&access, &navigation(vec![archived("ws", "2026-05-02")])),
        ..Default::default()
    };
    sidebar.signed_out();
    assert!(
        !serde_json::to_string(&sidebar)
            .unwrap()
            .contains("Sailboat")
    );
}

#[test]
fn saved_archives_keep_the_latest_independently_of_the_active_limit() {
    let access = access();
    let active = (0..MAX_ROWS + 3).map(|id| raw(&format!("open-{id}")));
    let past = (0..MAX_ARCHIVES + 3)
        .map(|id| archived(&format!("archive-{id}"), &format!("{}-01-01", 2000 + id)));
    let index = saved(&access, &navigation(active.chain(past).collect()));
    let offer = index.offers(&fleet(&access)).pop().unwrap();
    assert_eq!(offer.requests().count(), MAX_ROWS);
    assert_eq!(offer.archives().count(), MAX_ARCHIVES);
    assert_eq!(offer.archives().last().unwrap().0, "archive-3");
}

#[test]
fn saved_archive_records_reject_malformed_and_ambiguous_identities() {
    let access = access();
    let nav = navigation(vec![raw("open"), archived("ws", "2026-01-01")]);
    let valid = serde_json::to_value(saved(&access, &nav)).unwrap();
    let mut duplicate = valid.clone();
    duplicate[0]["archives"][0]["row"]["id"] = json!("OPEN");
    let mut invalid = valid.clone();
    invalid[0]["archives"][0]["main"] = json!("chat\n");
    let mut oversized = valid.clone();
    oversized[0]["archives"] = json!(vec![valid[0]["archives"][0].clone(); MAX_ARCHIVES + 1]);
    for data in [duplicate, invalid, oversized] {
        assert!(serde_json::from_value::<Index>(data).is_err());
    }
    let mut legacy = valid;
    legacy[0].as_object_mut().unwrap().remove("archives");
    let old: Index = serde_json::from_value(legacy).unwrap();
    let offer = old.offers(&fleet(&access)).pop().unwrap();
    assert_eq!(offer.requests().count(), 1);
    assert_eq!(offer.archives().count(), 0);
}
