use super::*;
use crate::{AttachmentStore, BotState};
use desktop_core::Client;
use gpui::{TestAppContext, Window};
use serde_json::json;
use std::fs;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x04\0\0\0\xb5\x1c\x0c\x02\
    \0\0\0\x0bIDAT\x78\xda\x63\x64\xf8\x0f\0\x01\x05\x01\x01\x27\x18\xe3\x66\0\0\0\0IEND\xae\x42\x60\x82";

#[test]
fn an_image_only_draft_keeps_one_local_chip_until_the_frame_is_released() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("selected.PNG");
    let directory = temp.path().join("attachments");
    fs::write(&source, PNG)?;
    let runtime = tokio::runtime::Builder::new_current_thread().build()?;
    let image = runtime.block_on(StagedImage::copy(source.clone(), directory.clone()))?;
    fs::write(&source, b"changed")?;
    let device = image.file.device(&directory).unwrap();
    assert_eq!(runtime.block_on(device.bytes(1024))?, PNG);

    let _guard = runtime.enter();
    let mut app = TestAppContext::single();
    app.update(|cx| {
        gpui_component::init(cx);
        let layout = include_str!("../../../../../dimensions.json");
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(layout).unwrap());
    });
    let (view, cx) = app.add_window_view(|window, cx| bot(&directory, window, cx));
    let mut mounted = view.update(cx, |chat, cx| image.mount(chat, cx))?;
    view.update(cx, |chat, cx| {
        assert!(chat.has_draft(cx));
        assert!(chat.editor.read(cx).value().is_empty());
        assert!(!mounted.prepare(chat, &directory, cx)?);
        let [file] = chat.files.as_slice() else {
            anyhow::bail!("Expected a single draft image.");
        };
        assert_eq!(file.read(cx).display_name(), "selected.PNG");
        assert!(matches!(file.read(cx).state, Transfer::Staged));
        assert!(chat.outbox.read(cx).entries.is_empty());
        chat.files.clear();
        assert!(mounted.prepare(chat, &directory, cx).is_err());
        assert!(chat.files.is_empty());
        Ok::<_, anyhow::Error>(())
    })?;
    drop(mounted);
    assert_eq!(fs::read_dir(&directory)?.count(), 0);
    assert_eq!(fs::read(source)?, b"changed");
    Ok(())
}

#[tokio::test]
async fn a_changed_selection_cannot_bypass_the_frame_image_limits_or_leave_a_copy() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("selected.png");
    let directory = temp.path().join("attachments");
    let copy = || StagedImage::copy(source.clone(), directory.clone());
    fs::write(&source, b"ordinary text")?;
    assert!(copy().await.is_err());
    fs::write(&source, PNG)?;
    fs::OpenOptions::new()
        .write(true)
        .open(&source)?
        .set_len(FrameDraft::MAX_IMAGE_BYTES + 1)?;
    assert!(copy().await.is_err());
    assert_eq!(fs::read_dir(directory)?.count(), 0);
    Ok(())
}

fn bot(directory: &Path, window: &mut Window, cx: &mut Context<ChatPane>) -> ChatPane {
    let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
    client.bind_local(&serde_json::from_value(json!({
        "id":"dev", "machineId":"install", "name":"Studio", "version":"1", "platform":"linux"
    })).unwrap()).unwrap();
    let mut pane = ChatPane::new(client, "chat".into(), window, cx);
    pane.set_bot_state(BotState::Active, window, cx);
    let directory = directory.to_owned();
    pane.set_attachment_store(AttachmentStore::new(
        "install\0chat".into(),
        directory.clone(),
        || Ok(()),
        move |file| file.device(&directory),
    ));
    pane
}
