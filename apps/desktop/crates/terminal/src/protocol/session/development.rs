use super::{Changed, Session, Size};
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, HarnessTerminal};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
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

const SIZE: Size = Size { cols: 80, rows: 24 };

async fn exercise(original: &Session, replacement: &Session) -> Result<()> {
    ensure!(original.request(SIZE, true).await?.is_none());
    let installer = Session::managed(
        original.client.clone(),
        HarnessTerminal::Installation {
            key: original.key.clone(),
            terminal_id: Uuid::new_v4().to_string(),
        },
    );
    ensure!(installer.open(SIZE).await.unwrap_err().is::<Changed>());
    ensure!(original.request(SIZE, true).await?.is_none());
    let (first, one) = original.connect(SIZE, 0).await?;
    let other = original.fresh(None);
    let (second, two) = other.connect(SIZE, 0).await?;
    ensure!(second.terminal_id == first.terminal_id);
    let remembered = super::ShellTarget::lookup(original.client.clone(), original.key.clone())
        .await?
        .context("Missing restored shell")?;
    drop((one, two));
    other.stop(false).await?;
    let (new, stream) = replacement.connect(SIZE, 0).await?;
    ensure!(new.terminal_id != first.terminal_id);
    let stale = original
        .open(SIZE)
        .await
        .unwrap_err()
        .downcast::<Changed>()?;
    ensure!(
        stale
            .0
            .as_ref()
            .is_some_and(|current| current.terminal_id == new.terminal_id)
    );
    ensure!(original.stop(true).await.unwrap_err().is::<Changed>());
    original.stop(false).await?;
    remembered.close().await?;
    let joined = original.fresh(stale.0);
    let (current, second_stream) = joined.connect(SIZE, 0).await?;
    ensure!(current.terminal_id == new.terminal_id);
    let sign_in = Session::managed(
        original.client.clone(),
        HarnessTerminal::SignIn {
            key: Some(original.key.clone()),
            terminal_id: current.terminal_id.clone(),
        },
    );
    ensure!(sign_in.open(SIZE).await?.terminal_id == new.terminal_id);
    sign_in.stop(false).await?;
    ensure!(replacement.open(SIZE).await?.terminal_id == new.terminal_id);
    drop((stream, second_stream));
    super::ShellTarget::lookup(original.client.clone(), original.key.clone())
        .await?
        .context("Replacement lost")?
        .close()
        .await?;
    ensure!(original.request(SIZE, true).await?.is_none());
    Ok(())
}

#[tokio::test]
#[ignore = "creates and closes two disposable shells on this checkout's development server"]
async fn stale_terminal_cannot_close_a_replacement_shell() -> Result<()> {
    ensure!(std::env::var("CODEVISOR_DESKTOP_TEST_TERMINAL").as_deref() == Ok("1"));
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../tmp")
        .canonicalize()?;
    let record: Record = serde_json::from_slice(&std::fs::read(
        dir.join(".codevisor/data/server-port.json"),
    )?)?;
    let client = Client::new(&format!("http://127.0.0.1:{}", record.port), None)?;
    let health: Health = client.get("/v1/health").await?;
    ensure!(
        record.pid != 0
            && record.pid == health.process_id
            && !record.boot_id.is_empty()
            && record.boot_id == health.boot_id
    );
    client.identify(None).await?;
    client.verify_connection().await?;
    let key = format!("desktop-test-{}", Uuid::new_v4());
    let original = Session::new(
        client,
        key,
        dir.to_str().context("Invalid worktree")?.into(),
    );
    let replacement = original.fresh(None);
    let result = exercise(&original, &replacement).await;
    let cleanup = replacement.stop(false).await;
    original.stop(false).await?;
    cleanup?;
    result
}
