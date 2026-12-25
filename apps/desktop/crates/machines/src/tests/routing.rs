use super::*;
use crate::{cloud::Consent, sandbox::Lifecycle};
use serde_json::{from_value, json};

#[test]
fn sandbox_requests_keep_server_and_cloud_origins_and_authorization_separate() {
    let mut api = Api::new(
        desktop_core::Client::new("http://127.0.0.1:10001", Some("local-mock".into())).unwrap(),
    );
    assert!(
        Source::Cloud
            .request(&api, Method::GET, "sandboxes")
            .is_err()
    );
    api.cloud = Some(crate::CloudSession::new("https://cloud.invalid", "cloud-mock").unwrap());
    for (source, url, header) in [
        (
            Source::Server,
            "http://127.0.0.1:10001/v1/sandbox-accounts/a%2Fb?cascade=true",
            "Bearer local-mock",
        ),
        (
            Source::Cloud,
            "https://cloud.invalid/api/sandbox-accounts/a%2Fb?cascade=true",
            "Bearer cloud-mock",
        ),
    ] {
        let path = format!("sandbox-accounts/{}?cascade=true", path_id("a/b").unwrap());
        let request = source
            .request(&api, Method::DELETE, &path)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(request.method(), Method::DELETE);
        assert_eq!(request.url().as_str(), url);
        let authorization = &request.headers()[reqwest::header::AUTHORIZATION];
        assert!(authorization.is_sensitive());
        assert_eq!(authorization, header);
    }
}

fn snapshot(source: Source) -> Snapshot {
    let (id, name) = match source {
        Source::Cloud => ("daytona", "Cloud"),
        Source::Server => ("tart", "Mac"),
    };
    let vendor = json!({"id":id,"displayName":name,"sandboxNoun":"sandbox","tested":true,"accountFields":[],"profileFields":[]});
    let mut sandbox: Sandbox = from_value(json!({
        "id":id,"provider":id,"name":name,"projectId":"project","profileId":id,
        "state":"ready","createdAt":"2026-01-01T00:00:00Z"
    }))
    .unwrap();
    sandbox.source = source;
    Snapshot {
        vendors: Ok(from_value(json!({
            "providers":[vendor], "capabilities":[name], "maximums":{id:{"cpu":4}}
        }))
        .unwrap()),
        accounts: Ok(from_value(json!({"accounts":[
            {"id":id,"provider":id,"values":{},"secretsSet":[]}
        ]}))
        .unwrap()),
        profiles: Ok(from_value(json!({"profiles":[
            {"id":id,"name":name,"provider":id,"accountId":id,"values":{}}
        ]}))
        .unwrap()),
        availability: Ok(from_value(json!({"profiles":[{"profileId":id,"full":false}]})).unwrap()),
        sandboxes: Ok(vec![sandbox]),
    }
}

#[test]
fn cloud_precedes_forwarded_copies_and_preserves_local_capabilities_and_limits() {
    let mut local = snapshot(Source::Server);
    let mut forwarded = snapshot(Source::Cloud);
    forwarded.profiles.as_mut().unwrap().profiles[0].name = "Stale".into();
    forwarded.availability.as_mut().unwrap().profiles[0].full = true;
    local
        .profiles
        .as_mut()
        .unwrap()
        .profiles
        .extend(forwarded.profiles.unwrap().profiles);
    local
        .availability
        .as_mut()
        .unwrap()
        .profiles
        .extend(forwarded.availability.unwrap().profiles);
    local
        .vendors
        .as_mut()
        .unwrap()
        .providers
        .extend(forwarded.vendors.unwrap().providers);
    local
        .sandboxes
        .as_mut()
        .unwrap()
        .extend(forwarded.sandboxes.unwrap());
    let mut data = Data::default();
    local
        .merge(snapshot(Source::Cloud), &mut data.warnings)
        .apply(&mut data)
        .unwrap();
    assert!(data.warnings.is_empty());
    let catalog = &data.catalog;
    assert_eq!(catalog.profiles.len(), 2);
    assert_eq!(catalog.profile("daytona").unwrap().name, "Cloud");
    assert_eq!(catalog.unavailable("daytona"), None);
    assert_eq!(catalog.vendors.providers.len(), 2);
    assert_eq!(catalog.vendors.capabilities, ["Mac"]);
    assert_eq!(catalog.vendors.maximums["tart"]["cpu"], 4.);
    assert_eq!(data.sandboxes.len(), 2);
    for (id, source) in [("daytona", Source::Cloud), ("tart", Source::Server)] {
        for operation in [
            Operation::DeleteProvider(id.into()),
            Operation::DeleteProfile(id.into()),
            Operation::Lifecycle {
                target: data.sandbox(id).unwrap().clone().into(),
                profile: None,
                action: Lifecycle::Destroy,
            },
        ] {
            assert_eq!(Source::for_operation(&operation, &data, true), Some(source));
        }
    }
    assert_eq!(
        Source::for_operation(&Operation::DeleteProvider("gone".into()), &data, true),
        None
    );
}

#[test]
fn a_cloud_only_catalog_on_a_runner_keeps_writes_on_the_cloud_origin() {
    let mut data = Data::default();
    snapshot(Source::Cloud)
        .with_cloud_sources()
        .apply(&mut data)
        .unwrap();
    data.sandboxes[0].power = Some(crate::sandbox::Power::Paused);
    for operation in [
        Operation::DeleteProvider("daytona".into()),
        Operation::DeleteProfile("daytona".into()),
        Operation::Lifecycle {
            target: data.sandbox("daytona").unwrap().clone().into(),
            profile: None,
            action: Lifecycle::Wake,
        },
    ] {
        assert_eq!(
            Source::for_operation(&operation, &data, true),
            Some(Source::Cloud)
        );
    }
}

#[test]
fn refresh_updates_available_sandboxes_without_losing_unreachable_ones() {
    let local = snapshot(Source::Server).sandboxes.unwrap();
    let hosted = snapshot(Source::Cloud).sandboxes.unwrap();
    let mut previous = [local.clone(), hosted.clone()].concat();
    for sandbox in &mut previous {
        sandbox.name = "Cached".into();
    }
    for (missing, updates) in [
        (
            Source::Server,
            SandboxUpdate::combine(Err(anyhow::anyhow!("offline")), Ok(hosted)),
        ),
        (
            Source::Cloud,
            SandboxUpdate::combine(Ok(local), Err(anyhow::anyhow!("offline"))),
        ),
    ] {
        let (records, warning) = updates.unwrap().apply(&previous);
        assert!(warning.is_some());
        assert_eq!(records.len(), 2);
        for record in records {
            assert_eq!(record.name == "Cached", record.source == missing);
        }
    }
    let updates = SandboxUpdate::combine(Ok(vec![]), Ok(vec![])).unwrap();
    let (records, warning) = updates.apply(&previous);
    assert!(records.is_empty());
    assert!(warning.is_none());
    assert!(
        SandboxUpdate::combine(
            Err(anyhow::anyhow!("offline")),
            Err(anyhow::anyhow!("offline"))
        )
        .is_err()
    );
}

#[test]
fn last_provider_removal_does_not_promise_recovery_of_cleared_records() {
    let mut data = Data::default();
    snapshot(Source::Cloud).apply(&mut data).unwrap();
    let current = &mut data.sandboxes[0];
    current.workspace_id = Some("workspace".into());
    current.account_id = Some("daytona".into());
    let warning = data.catalog.removal("daytona", &[], &data.sandboxes);
    assert!(warning.contains("1 workspace"));
    assert!(warning.contains("1 profile"));
    assert!(warning.contains("last Cloud provider"));
    assert!(!warning.contains("archives"));
}

#[test]
fn partial_outages_keep_usable_settings_and_report_the_missing_source() {
    let mut local = snapshot(Source::Server);
    let mut cloud = snapshot(Source::Cloud);
    local.accounts = Err(anyhow::anyhow!("local failure"));
    cloud.sandboxes = Err(anyhow::anyhow!("cloud failure"));
    let mut data = Data::default();
    local
        .merge(cloud, &mut data.warnings)
        .apply(&mut data)
        .unwrap();
    assert_eq!(data.catalog.accounts[0].source, Source::Cloud);
    assert_eq!(data.sandboxes[0].source, Source::Server);
    assert_eq!(
        data.warnings,
        [
            "Couldn’t load local providers.",
            "Couldn’t load Cloud sandboxes."
        ]
    );
}

#[test]
fn cloud_only_machine_has_no_local_outage_and_drops_cached_local_sandboxes() {
    let unavailable = || {
        anyhow::Error::new(desktop_core::ServerError {
            status: StatusCode::NOT_IMPLEMENTED,
            message: "Sandboxes are unavailable here".into(),
        })
    };
    let local = Snapshot {
        vendors: Err(unavailable()),
        accounts: Err(unavailable()),
        profiles: Err(unavailable()),
        availability: Err(unavailable()),
        sandboxes: Err(unavailable()),
    };
    let mut data = Data::default();
    local
        .merge(snapshot(Source::Cloud), &mut data.warnings)
        .apply(&mut data)
        .unwrap();
    assert!(data.warnings.is_empty());
    assert_eq!(data.catalog.profiles.len(), 1);
    assert_eq!(data.catalog.profiles[0].source, Source::Cloud);
    let stale = snapshot(Source::Server).sandboxes.unwrap();
    let refresh = SandboxUpdate::combine(Err(unavailable()), Ok(data.sandboxes)).unwrap();
    let (items, warning) = refresh.apply(&stale);
    assert!(warning.is_none());
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].source, Source::Cloud);
    assert!(SandboxUpdate::combine(Err(unavailable()), Err(anyhow::anyhow!("offline"))).is_err());
}

#[test]
fn lifecycle_review_cannot_move_to_a_replacement_or_another_owner() {
    let mut data = Data::default();
    snapshot(Source::Cloud)
        .with_cloud_sources()
        .apply(&mut data)
        .unwrap();
    let old = data.sandboxes[0].clone();
    let operation = Operation::Lifecycle {
        target: old.clone().into(),
        profile: None,
        action: Lifecycle::Destroy,
    };
    assert_eq!(
        Source::for_operation(&operation, &data, true),
        Some(Source::Cloud)
    );
    assert_eq!(Source::for_operation(&operation, &data, false), None);
    data.sandboxes[0].device_id = Some("new-device".into());
    assert_eq!(Source::for_operation(&operation, &data, true), None);
    data.sandboxes[0] = old.clone();
    data.sandboxes[0].source = Source::Server;
    assert_eq!(Source::for_operation(&operation, &data, true), None);
    data.sandboxes.push(old);
    assert_eq!(Source::for_operation(&operation, &data, true), None);
}

#[test]
fn restore_binds_the_profile_provider_and_current_options() {
    let mut data = Data::default();
    snapshot(Source::Cloud)
        .with_cloud_sources()
        .apply(&mut data)
        .unwrap();
    let item = &mut data.sandboxes[0];
    item.state = crate::sandbox::State::Archived;
    item.kept_in_cloud = true;
    item.cloud_recovery = true;
    item.workspace_id = Some("workspace".into());
    let original = item.clone();
    let profile = original
        .restore_profile(&data.catalog.profiles)
        .unwrap()
        .clone();
    let review = Operation::Lifecycle {
        target: original.clone().into(),
        profile: Some(profile.clone().into()),
        action: Lifecycle::Restore,
    };
    assert_eq!(Source::for_operation(&review, &data, true), None);
    data.consent = Some(Consent {
        agreed: false,
        statement_version: Consent::VERSION + 1,
    });
    assert!(data.enablement_required());
    assert_eq!(Source::for_operation(&review, &data, true), None);
    data.consent = Some(Consent {
        agreed: true,
        statement_version: Consent::VERSION,
    });
    assert!(!data.enablement_required());
    assert_eq!(
        Source::for_operation(&review, &data, true),
        Some(Source::Cloud)
    );
    let mut live = profile.clone();
    live.account_id = Some("other".into());
    data.catalog.profiles = vec![live];
    assert_eq!(Source::for_operation(&review, &data, true), None);
    let mut live = profile.clone();
    live.values
        .insert("cpu".into(), crate::fields::Value::Number(8.));
    data.catalog.profiles = vec![live];
    assert_eq!(Source::for_operation(&review, &data, true), None);
    let mut live = profile.clone();
    live.source = Source::Server;
    assert!(original.restore_profile(&[live]).is_none());
    let mut live = profile.clone();
    live.provider = "other".into();
    assert!(original.restore_profile(&[live]).is_none());
    assert!(
        original
            .restore_profile(&[profile.clone(), profile])
            .is_none()
    );
    data.catalog.profiles.clear();
    assert_eq!(Source::for_operation(&review, &data, true), None);
}
