use std::{cell::RefCell, collections::HashMap};

use super::{
    Offer, Server, Snapshot,
    server::{AgentSession, Harness},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, from_value, json};

struct Fixture {
    machine: &'static str,
    navigation: Value,
    harnesses: Value,
    listings: HashMap<&'static str, Value>,
    queried: RefCell<Vec<String>>,
    writes: RefCell<Vec<Value>>,
    fault: Option<&'static str>,
}

impl Fixture {
    fn new() -> Self {
        Self {
            machine: "host",
            navigation: json!({
                "projects": [{
                    "id": "app", "name": "Example", "createdAt": "2026-02-01",
                    "locations": [
                        {"serverId": "other", "folderPath": "/src/elsewhere"},
                        {"serverId": "host", "folderPath": "/src/app"}
                    ]
                }],
                "sessions": []
            }),
            harnesses: json!([{"id":"one","enabled":true,"readiness":{"state":"ready"}}]),
            listings: HashMap::from([("one", json!([{"sessionId":"ext","cwd":"/src/app"}]))]),
            queried: RefCell::default(),
            writes: RefCell::default(),
            fault: None,
        }
    }

    async fn offer(&self) -> Offer {
        Offer::find(self, "APP").await.unwrap().unwrap()
    }
}

impl Server for Fixture {
    async fn snapshot(&self, id: &str) -> Result<Snapshot> {
        Snapshot::for_project(from_value(self.navigation.clone())?, self.machine, id)
    }

    async fn harnesses(&self) -> Result<Vec<Harness>> {
        Ok(from_value(self.harnesses.clone())?)
    }

    async fn agent_sessions(&self, harness: &str) -> Result<Vec<AgentSession>> {
        self.queried.borrow_mut().push(harness.into());
        let listing = self.listings.get(harness).context("Harness offline")?;
        Ok(from_value(listing.clone())?)
    }

    async fn create_session(&self, body: &Value) -> Result<()> {
        self.writes.borrow_mut().push(body.clone());
        ensure!(
            body["agentSessionId"].as_str() != self.fault,
            "Import failed"
        );
        Ok(())
    }
}

#[tokio::test]
async fn only_ready_harnesses_are_scanned_and_the_same_id_can_belong_to_different_harnesses() {
    let mut server = Fixture::new();
    server.harnesses = json!([
        {"id":"disabled","enabled":false,"readiness":{"state":"ready"}},
        {"id":"offline","enabled":true,"readiness":{"state":"ready"}},
        {"id":"one","enabled":true,"readiness":{"state":"ready"}},
        {"id":"one","enabled":true,"readiness":{"state":"ready"}},
        {"id":"two","enabled":true,"readiness":{"state":"ready"}},
        {"id":"unavailable","enabled":true,"readiness":{"state":"unavailable"}}
    ]);
    server.navigation["sessions"] = json!([
        {"serverId":"other","harnessId":"one","agentSessionId":"ext"},
        {"serverId":"host","harnessId":"one","agentSessionId":"known","projectId":"different"}
    ]);
    server.listings.insert("one", json!([
        {"sessionId":"known","cwd":"/src/app"},
        {"sessionId":"other-folder","cwd":"/src/elsewhere"},
        {"sessionId":"ext","cwd":"/src/./temp/../app/","title":"Build","updatedAt":"2026-02-02T03:04:05.123+02:00"},
        {"sessionId":"ext","cwd":"/src/app"},
        {"sessionId":"child","cwd":"/src/app/packages"},
        {"sessionId":"   ","cwd":"/src/app"}
    ]));
    server.listings.insert(
        "two",
        json!([
            {"sessionId":"ext","cwd":"/src/app","updatedAt":"invalid"}
        ]),
    );

    let offer = server.offer().await;
    assert_eq!(server.queried.take(), ["offline", "one", "two"]);
    assert_eq!(
        offer.message(),
        "Codevisor found 2 existing agent chats in “Example”. Import them to continue those conversations here."
    );
    assert!(server.writes.borrow().is_empty());

    server.listings.clear();
    offer.respond(Some(0), &server).await.unwrap();
    assert_eq!(
        server.writes.take(),
        [
            json!({
                "projectId":"app", "harnessId":"one", "agentSessionId":"ext", "title":"Build",
                "origin":"imported", "createdAt":"2026-02-02T01:04:05.123Z", "updatedAt":"2026-02-02T01:04:05.123Z"
            }),
            json!({"projectId":"app","harnessId":"two","agentSessionId":"ext","origin":"imported","title":"Session"})
        ]
    );
}

#[tokio::test]
async fn dismissal_and_not_now_never_import() {
    let server = Fixture::new();
    for choice in [None, Some(1), Some(2)] {
        server.offer().await.respond(choice, &server).await.unwrap();
    }
    assert!(server.writes.borrow().is_empty());
}

#[tokio::test]
async fn approval_only_applies_to_offered_chats_that_are_still_unknown() {
    let mut server = Fixture::new();
    server.navigation["projects"][0]["locations"][1]["folderPath"] = json!(r"D:\Src\App");
    server.listings.insert(
        "one",
        json!([
            {"sessionId":"ext","cwd":"d:/src/app/"},
            {"sessionId":"other-drive","cwd":"C:/src/app"}
        ]),
    );
    let offer = server.offer().await;
    assert_eq!(
        offer.message(),
        "Codevisor found 1 existing agent chat in “Example”. Import them to continue those conversations here."
    );
    server.navigation["sessions"] = json!([
        {"serverId":"host","harnessId":"one","agentSessionId":"ext"}
    ]);
    assert!(Offer::find(&server, "app").await.unwrap().is_none());

    server
        .listings
        .insert("one", json!([{"sessionId":"later","cwd":"d:/src/app"}]));
    offer.respond(Some(0), &server).await.unwrap();
    assert!(server.writes.borrow().is_empty());
}

#[tokio::test]
async fn discovery_requires_a_matching_project_on_the_connected_machine() {
    let mut server = Fixture::new();
    server.machine = "missing";
    assert!(Offer::find(&server, "app").await.is_err());
    server.machine = "host";
    for flag in ["isScratch", "isBot"] {
        server.navigation["projects"][0][flag] = json!(true);
        assert!(Offer::find(&server, "app").await.is_err());
        server.navigation["projects"][0][flag] = json!(false);
    }
    assert!(server.queried.borrow().is_empty());
}

#[tokio::test]
async fn losing_or_moving_the_project_invalidates_the_offer() {
    for change in ["removed", "moved", "machine"] {
        let mut server = Fixture::new();
        let offer = server.offer().await;
        match change {
            "removed" => server.navigation["projects"] = json!([]),
            "moved" => {
                server.navigation["projects"][0]["locations"][1]["folderPath"] = json!("/src/new")
            }
            _ => {
                server.machine = "other";
                server.navigation["projects"][0]["locations"][0]["folderPath"] = json!("/src/app");
            }
        }
        assert!(offer.respond(Some(0), &server).await.is_err(), "{change}");
        assert!(server.writes.borrow().is_empty());
    }
}

#[tokio::test]
async fn one_failed_import_does_not_prevent_the_rest_or_retry_the_failed_write() {
    let mut server = Fixture::new();
    server.fault = Some("first");
    server.listings.insert(
        "one",
        json!([
            {"sessionId":"first","cwd":"/src/app"},
            {"sessionId":"second","cwd":"/src/app","updatedAt":"2026-02-01T12:00:00Z"}
        ]),
    );
    assert!(
        server
            .offer()
            .await
            .respond(Some(0), &server)
            .await
            .is_err()
    );
    let writes = server.writes.take();
    assert_eq!(writes.len(), 2);
    assert_eq!(writes[0]["agentSessionId"], "first");
    assert_eq!(writes[1]["agentSessionId"], "second");
    assert_eq!(writes[1]["createdAt"], "2026-02-01T12:00:00.000Z");
}
