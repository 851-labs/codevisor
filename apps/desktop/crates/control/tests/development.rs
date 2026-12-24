#![cfg(target_os = "macos")]
use anyhow::{Context, Result, ensure};
use desktop_core::Client;
use serde_json::{Value, json};
use uuid::Uuid;

fn desktop() -> Result<(Client, String)> {
    let id: Uuid = std::env::var("CODEVISOR_DESKTOP_CLIENT_ID")?.parse()?;
    let port_file = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../tmp/.codevisor/data/server-port.json");
    let record: Value = serde_json::from_slice(&std::fs::read(port_file)?)?;
    let port = u16::try_from(record["port"].as_u64().context("Missing port")?)?;
    let client = Client::new(&format!("http://127.0.0.1:{port}"), None)?;
    Ok((client, format!("/v1/clients/{id}")))
}

#[tokio::test]
#[ignore = "requires the wide Rust development window and its explicit client id"]
async fn native_window_replies_track_drawers_minimize_and_restore() -> Result<()> {
    let (client, url) = desktop()?;
    let context = format!("{url}/context");
    let control = format!("{url}/window");
    let before: Value = client.get(&context).await?;
    let window = &before["window"];
    ensure!(window["isMinimized"] == false && window["isFullscreen"] == false);
    let width = window["width"].as_f64().context("Missing width")?;
    ensure!(
        width > 1000.,
        "Start with the desktop window at least 1001 points wide"
    );
    let frame = |width| {
        json!({
            "action":"frame","width":width,"height":window["height"],"x":window["x"],"y":window["y"]
        })
    };
    let check: Result<()> = async {
        let narrow: Value = client.post(&control, &frame(680.)).await?;
        ensure!(narrow["window"]["width"].as_f64() == Some(680.));
        ensure!(narrow["window"]["sidebarVisible"] == false);
        let shown: Value = client
            .post(&control, &json!({"action":"sidebar","visible":true}))
            .await?;
        ensure!(shown["window"]["sidebarVisible"] == true);
        let confirmed: Value = client.get(&context).await?;
        ensure!(confirmed["window"]["sidebarVisible"] == true);
        let minimized: Value = client.post(&control, &json!({"action":"minimize"})).await?;
        ensure!(minimized["window"]["isMinimized"] == true);
        Ok(())
    }
    .await;
    let restored = client
        .post::<Value>(&control, &json!({"action":"restore"}))
        .await;
    let wide = client.post::<Value>(&control, &frame(width)).await;
    check?;
    ensure!(restored?["window"]["isMinimized"] == false);
    let final_state = wide?;
    ensure!(final_state["window"] == *window);
    ensure!(final_state["workspaceId"] == before["workspaceId"]);
    Ok(())
}

#[tokio::test]
#[ignore = "requires the Rust development window with a local split open"]
async fn live_split_round_trip_preserves_focus_and_refuses_a_stale_resize() -> Result<()> {
    let (client, url) = desktop()?;
    let context = format!("{url}/context");
    let layout = format!("{url}/layout");
    let before: Value = client.get(&context).await?;
    let workspace = selected(&before)?;
    let tab = workspace["tabs"]
        .as_array()
        .context("Missing tabs")?
        .iter()
        .find(|tab| tab["id"] == workspace["tabId"])
        .context("Missing current tab")?;
    let split = tab["splits"]
        .as_array()
        .and_then(|splits| splits.first())
        .context("Open a split in this window")?;
    let children = split["children"]
        .as_array()
        .context("Missing split groups")?;
    ensure!(children.len() == 2);
    let mut request = json!({
        "workspaceId":workspace["id"], "focus":false,
        "action": {"kind":"resize","tabId":tab["id"],"branchPath":split["branchPath"],
                   "fractions":split["fractions"],"expectedChildren":children},
    });
    let response: Value = client.post(&layout, &request).await?;
    ensure!(selected(&response)?["paneId"] == workspace["paneId"]);
    request["action"]["expectedChildren"] = json!([children[1], children[0]]);
    ensure!(client.post::<Value>(&layout, &request).await.is_err());
    let after: Value = client.get(&context).await?;
    ensure!(selected(&after)?["tabs"] == workspace["tabs"]);
    ensure!(after["workspaceId"] == before["workspaceId"]);
    Ok(())
}

fn selected(snapshot: &Value) -> Result<&Value> {
    snapshot["workspaces"]
        .as_array()
        .context("Missing workspaces")?
        .iter()
        .find(|ws| ws["id"] == snapshot["workspaceId"])
        .context("Missing selected workspace")
}
