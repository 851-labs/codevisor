use super::{CLOUD, Owner, Route};
use crate::{CloudSession, machine::ServerInfo};
use anyhow::{Context, Result, ensure};
use desktop_core::Client;
use reqwest::{Method, redirect::Policy};
use serde::Deserialize;
use std::{path::Path, time::Duration};

#[derive(Deserialize)]
struct Login {
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Worktree {
    port: u16,
    pid: u32,
    boot_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    process_id: u32,
    boot_id: String,
}

async fn worktree() -> Result<Route> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../tmp/.codevisor/data/server-port.json");
    let record: Worktree = serde_json::from_slice(&std::fs::read(path)?)?;
    ensure!(record.port != 0 && record.pid != 0 && !record.boot_id.trim().is_empty());
    let client = Client::new(&format!("http://127.0.0.1:{}", record.port), None)?;
    let health: Health = client.get("/v1/health").await?;
    ensure!(health.process_id == record.pid && health.boot_id == record.boot_id);
    let machine = client.identify(None).await?;
    let info = ServerInfo::load(&client).await?;
    let device = info
        .cloud_device_id
        .context("Connect the worktree server to development Cloud.")?;
    Ok(Route {
        machine,
        client,
        device,
    })
}

async fn inspect(cloud: &CloudSession, server: Route) -> Result<()> {
    let presence = cloud.machines().await?;
    let registration = server
        .registration(&presence)
        .context("Worktree device is missing or ambiguous.")?;
    ensure!(
        registration
            .public_key
            .as_ref()
            .is_some_and(|key| !key.is_empty())
    );
    ensure!(registration.ephemeral.is_none());
    ensure!(server.verify().await.is_some());
    let routes = [server];
    let local = Owner::new(cloud.clone(), &routes[0].device, &routes, &presence)
        .context("Invalid worktree host.")?;
    let hosted =
        Owner::new(cloud.clone(), CLOUD, &routes, &presence).context("Invalid Cloud host.")?;
    for owner in [local, hosted] {
        let rows = owner.list().await?;
        ensure!(
            rows.iter()
                .all(|row| row.device_id.as_deref() != Some(&routes[0].device))
        );
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires a registered worktree server and CODEVISOR_DESKTOP_TEST_CLOUD_PORT"]
async fn sandbox_inventories_exclude_the_persistent_development_machine() -> Result<()> {
    let route = worktree().await?;
    let port = std::env::var("CODEVISOR_DESKTOP_TEST_CLOUD_PORT")?.parse::<u16>()?;
    ensure!(port != 0);
    let origin = format!("http://127.0.0.1:{port}");
    let login = reqwest::Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?
        .post(format!("{origin}/dev/login"))
        .header("content-type", "application/json")
        .body("")
        .send()
        .await?
        .error_for_status()?
        .json::<Login>()
        .await?;
    let cloud = CloudSession::new(&origin, &login.token)?;
    let result = inspect(&cloud, route).await;
    cloud
        .request(Method::POST, "auth/sign-out")
        .header("origin", &origin)
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await?
        .error_for_status()?;
    result
}
