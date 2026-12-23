use super::*;
use crate::test_support::{identity, machine};
use serde_json::Value;

fn frame(value: Value) -> Frame {
    serde_json::from_value(value).unwrap()
}

#[test]
fn ticket_and_hello_use_the_same_app_tunnel_identity_without_a_bearer() {
    let identity = identity();
    let origin = Origin::parse("https://realtime.example").unwrap();
    let ticket = Ticket {
        ticket: "one-use".to_owned(),
    };
    let request = request(&origin, ticket, &identity).unwrap();
    let message = hello(&identity, Some("resume-handle"));
    let body: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
    let device = &body["device"];
    assert_eq!(request.uri().to_string(), "wss://realtime.example/connect");
    assert!(!request.headers().contains_key("authorization"));
    assert_eq!(request.headers()["x-codevisor-ticket"], "one-use");
    assert!(request.headers()["x-codevisor-ticket"].is_sensitive());
    assert_eq!(
        request.headers()["x-codevisor-tunnel-endpoint"],
        device["tunnelEndpointId"].as_str().unwrap()
    );
    assert_eq!(body["resume"], "resume-handle");
    assert_eq!(body["protocol"], 2);
    #[cfg(feature = "relay")]
    {
        assert_eq!(device["tunnelEndpointId"], identity.relay.endpoint_id());
        assert_eq!(device["publicKey"], identity.relay.public_key());
    }
}

#[test]
fn invalid_welcomes_cannot_install_a_roster_or_replace_resume_state() {
    let mut resume = Some("previous".to_owned());
    for (protocol, id) in [(1, "connection"), (2, " ")] {
        let message = frame(json!({"t":"welcome","protocol":protocol,"connectionId":id,
            "machines":[machine("A",1)],"resume":"discard"}));
        assert!(matches!(
            message.update(&mut resume),
            Err(Problem::Protocol)
        ));
        assert_eq!(resume.as_deref(), Some("previous"));
    }
    for machines in [
        json!([machine("", 1)]),
        json!([machine("A", 1), machine("A", 2)]),
    ] {
        assert!(
            serde_json::from_value::<Frame>(json!({"t":"welcome","protocol":2,
            "connectionId":"connection","machines":machines}))
            .is_err()
        );
    }
}

#[tokio::test]
async fn authenticated_stream_preserves_roster_changes_and_scopes_offline_errors() {
    let (tx, mut rx) = mpsc::channel(10);
    let mut resume = None;
    let mut next = machine("A", 1);
    next["tunnel"]["relayUrl"] = Value::Null;
    next["name"] = json!("Renamed");
    for notice in [
        json!({"t":"welcome","protocol":2,"connectionId":"session","resume":"next",
            "machines":[machine("A",1)],"tunnel":"on",
            "relays":[{"url":"https://relay.example","quicPort":7842}]}),
        json!({"t":"presence","machine":next}),
        json!({"t":"presence","machine":machine("B",2)}),
        json!({"t":"error","code":"machine-offline","machineId":"A","channelId":"one"}),
        json!({"t":"error","code":"machine-offline","machineId":"B"}),
        json!({"t":"machine-reset","machineId":"A"}),
        json!({"t":"presence","machine":machine("A",1),"removed":true}),
        json!({"t":"welcome","protocol":2,"connectionId":"session","resumed":true,
            "machines":[machine("C",3)]}),
    ] {
        assert!(!frame(notice).deliver(&tx, &mut resume).await.unwrap());
    }
    assert!(
        frame(json!({"t":"pong"}))
            .deliver(&tx, &mut resume)
            .await
            .unwrap()
    );
    assert!(resume.is_none());
    let Update::Welcome {
        mut machines,
        #[cfg(feature = "relay")]
        config,
    } = rx.try_recv().unwrap().unwrap()
    else {
        panic!("missing welcome")
    };
    assert_eq!(machines.get("A").unwrap().name, "Machine A");
    #[cfg(feature = "relay")]
    assert!(config.enabled(false));

    let mut apply = |machines: &mut Roster| {
        let Update::Change(change) = rx.try_recv().unwrap().unwrap() else {
            panic!("missing presence")
        };
        assert!(machines.apply(change));
    };
    apply(&mut machines);
    assert_eq!(machines.get("A").unwrap().name, "Renamed");
    #[cfg(feature = "relay")]
    assert!(!machines.get("A").unwrap().target.has_route(&config, false));
    apply(&mut machines);
    assert!(machines.get("B").unwrap().target.online);
    apply(&mut machines);
    assert!(machines.get("A").unwrap().target.online);
    assert!(!machines.get("B").unwrap().target.online);
    apply(&mut machines);
    assert!(!machines.get("A").unwrap().target.online);
    apply(&mut machines);
    assert!(machines.get("A").is_none());
    let Update::Welcome {
        machines: latest,
        #[cfg(feature = "relay")]
        config,
    } = rx.try_recv().unwrap().unwrap()
    else {
        panic!("missing resumed welcome")
    };
    #[cfg(feature = "relay")]
    assert!(!config.enabled(false));
    assert!(machines.apply(Change::Replace(latest)));
    assert!(machines.get("B").is_none());
    assert!(machines.get("C").unwrap().target.online);
    assert!(rx.try_recv().is_err());
}
