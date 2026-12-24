use anyhow::{Context, Result, ensure};
use desktop_core::{
    Client,
    sync::{self, Update},
};
use std::time::Duration;

#[tokio::test]
#[ignore = "requires bun run dev in the same checkout"]
async fn worktree_machine_and_navigation_agree() -> Result<()> {
    let port_file = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../tmp/.codevisor/data/server-port.json");
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(port_file)?)?;
    let port = u16::try_from(record["port"].as_u64().context("Missing port")?)?;
    let client = Client::new(&format!("http://127.0.0.1:{port}"), None)?;
    let machine = client.identify(None).await?;
    client.verify_connection().await?;
    let mut feed = sync::subscribe(client, &machine);
    for round in 0..2 {
        let snapshot = async {
            while let Some(update) = feed.updates.recv().await {
                match update {
                    Update::Snapshot(info, nav) => return Ok((info, *nav)),
                    Update::Offline(e) => anyhow::bail!("Development server: {e}"),
                    _ => {}
                }
            }
            anyhow::bail!("Disconnected")
        };
        let (info, nav) = tokio::time::timeout(Duration::from_secs(15), snapshot).await??;
        ensure!(info.id == machine.id && info.machine_id == machine.machine_id);
        for pane in &nav.panes {
            ensure!(nav.workspace(&pane.workspace_id).is_some(), "Orphaned pane");
            if let Some(id) = pane.session_id() {
                ensure!(nav.session(id).is_some(), "Missing chat in navigation");
            }
        }
        if round == 0 {
            feed.reload.send(()).await?;
        }
    }
    Ok(())
}
