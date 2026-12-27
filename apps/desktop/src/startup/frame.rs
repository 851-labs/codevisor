use crate::{
    desk::{Connection, Desk, DeskEvent},
    profile::Profile,
    shell::frame_machine,
};
use anyhow::{Context as _, Result, ensure};
use desktop_chat::FrameDraft;
use desktop_core::Client;
use desktop_notifications::ChatNotificationManager;
use gpui::{AppContext as _, Entity, HeadlessAppContext, WindowHandle, px, size};
use gpui_component::Root;
use image::{
    ImageEncoder as _,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde::Deserialize;
use std::{
    cell::Cell,
    io::{self, Read},
    path::PathBuf,
    rc::Rc,
    sync::Arc,
    time::{Duration, Instant},
};

const MAX_FRAME_BYTES: usize = 8 * 1024;
const MAX_DRAFT_BYTES: usize = 16 * 1024;
const MAX_REQUEST_BYTES: usize = MAX_FRAME_BYTES + 6 * MAX_DRAFT_BYTES;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LaunchChoice {
    pub harness: String,
    pub model: String,
    pub effort: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Frame {
    port: u16,
    pid: u32,
    boot_id: String,
    pub tab: Option<uuid::Uuid>,
    pub file: Option<uuid::Uuid>,
    #[serde(default)]
    pub models: bool,
    pub launch: Option<LaunchChoice>,
    #[serde(default, deserialize_with = "draft_text")]
    draft: Option<String>,
    #[serde(default)]
    pub preview: bool,
    pub worked: Option<uuid::Uuid>,
    pub tools: bool,
    pub above_bottom: u16,
    pub sidebar: bool,
    pub inspector: bool,
    dark: bool,
    #[serde(default)]
    timings: bool,
    width: u16,
    height: u16,
    scale: u8,
    output: PathBuf,
    dimensions: desktop_ui::Dimensions,
}

fn draft_text<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

pub fn render() -> Result<()> {
    let start = Instant::now();
    let spec = Frame::read(io::stdin().lock())?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let connection = runtime.block_on(spec.connection())?;
    let client = connection.client.clone();
    spec.timing("connect", start);
    let scratch = tempfile::tempdir()?;
    let (result, writer) = {
        let _guard = runtime.enter();
        let (profile, writer) = Profile::open(scratch.path().join("client"))?;
        (spec.render(profile, connection), writer)
    };
    runtime.block_on(writer.finish());
    spec.publish(&result?, || {
        runtime
            .block_on(client.verify_connection())
            .context("The worktree machine changed before capture finished.")
    })
}

impl Frame {
    fn timing(&self, step: &str, since: Instant) {
        if self.timings {
            eprintln!("frame {step} {}ms", since.elapsed().as_millis());
        }
    }

    fn read(input: impl Read) -> Result<Self> {
        let mut bytes = Vec::new();
        input
            .take((MAX_REQUEST_BYTES + 1) as u64)
            .read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= MAX_REQUEST_BYTES, "Frame request too large.");
        let frame: Self = serde_json::from_slice(&bytes)
            .map_err(|_| anyhow::anyhow!("Invalid frame request."))?;
        ensure!(
            frame.draft.is_some() || bytes.len() <= MAX_FRAME_BYTES,
            "Frame request too large."
        );
        frame.validate()?;
        Ok(frame)
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            (420..=2560).contains(&self.width)
                && (320..=1600).contains(&self.height)
                && (1..=2).contains(&self.scale),
            "Invalid frame dimensions."
        );
        ensure!(self.dimensions.valid(), "Invalid desktop dimensions.");
        ensure!(
            !self.preview || self.file.is_some(),
            "Preview needs a file."
        );
        ensure!(self.tab.is_none() || self.file.is_none(), "Choose one tab.");
        if let Some(draft) = &self.draft {
            ensure!(
                self.file.is_none() && !self.preview,
                "Drafts require New Chat or a chat tab."
            );
            ensure!(
                (1..=MAX_DRAFT_BYTES).contains(&draft.len()) && !draft.contains('\0'),
                "Expected 1 to {MAX_DRAFT_BYTES} bytes of UTF-8 draft text without NUL."
            );
        }
        if self.models || self.launch.is_some() {
            ensure!(
                self.tab.is_none() && self.file.is_none(),
                "Model options require New Chat."
            );
        }
        if let Some(choice) = &self.launch {
            for id in [&choice.harness, &choice.model]
                .into_iter()
                .chain(&choice.effort)
            {
                ensure!(
                    !id.is_empty()
                        && id.encode_utf16().count() <= 512
                        && !id.chars().any(|c| c.is_whitespace() || c.is_control()),
                    "Invalid New Chat choice ID."
                );
            }
        }
        ensure!(
            self.tab.is_some() || self.file.is_some() || !self.inspector,
            "The inspector needs a tab."
        );
        ensure!(
            self.tab.is_some() || (self.worked.is_none() && self.above_bottom == 0),
            "The reading controls need a chat."
        );
        ensure!(
            self.worked.is_some() || !self.tools,
            "Choose a Worked section first."
        );
        ensure!(self.above_bottom <= 4096, "Invalid scroll distance.");
        ensure!(
            self.output.extension().is_some_and(|e| e == "png") && !self.output.try_exists()?,
            "Expected a new PNG file."
        );
        Ok(())
    }

    async fn connection(&self) -> Result<Connection> {
        use crate::profile::sidebar::{Owner, Route};
        let client = Client::read_only_worktree(self.port, self.pid, self.boot_id.clone())?;
        let machine = frame_machine(&client)
            .await
            .context("The worktree server is unavailable or changed. Start bun run dev.")?;
        let owner = Owner::for_connection(&machine, &client, Route::Development);
        Ok(Connection {
            client,
            machine,
            owner,
            previews: None,
        })
    }

    fn render(&self, profile: Profile, connection: Connection) -> Result<image::RgbaImage> {
        let start = Instant::now();
        let mut app = HeadlessAppContext::with_platform(
            gpui_platform::current_platform(true).text_system(),
            Arc::new(gpui_kit_assets::AllAssets),
            gpui_platform::current_headless_renderer,
        );
        app.allow_parking();
        app.update(|cx| {
            gpui_component::init(cx);
            cx.set_global(self.dimensions);
            cx.set_global(profile.preferences.project_choices.clone());
            desktop_bots::MachineFavorites::install(&profile.dir, cx);
            super::previews::install(cx);
            #[cfg(target_os = "linux")]
            crate::confirm::prompt::install(cx);
            crate::desk::menu::install(cx);
            crate::appearance::set(if self.dark { "dark" } else { "light" }, cx);
            desktop_ui::material::settle_scrollbars(cx);
        });
        let mut desk = None;
        let bounds = size(px(f32::from(self.width)), px(f32::from(self.height)));
        let window = app.open_window(bounds, |window, cx| {
            let alerts = ChatNotificationManager::disabled(&profile.dir);
            let profile = cx.new(|_| profile);
            #[cfg(feature = "voice")]
            let calls = cx.new(desktop_voice::VoiceCallCenter::new);
            let view = cx.new(|cx| {
                Desk::new(
                    connection,
                    profile,
                    alerts,
                    #[cfg(feature = "voice")]
                    calls,
                    window,
                    cx,
                )
            });
            desk = Some(view.clone());
            cx.new(|cx| Root::new(view, window, cx))
        })?;
        app.simulate_window_scale_factor_change(window.into(), f32::from(self.scale));
        app.update_window(window.into(), |_, window, cx| {
            window.simulate_mouse_move(gpui::point(px(-1.), px(-1.)), cx);
        })?;
        self.timing("initialize", start);
        let start = Instant::now();
        self.settle(&mut app, window, desk.context("Missing worktree window")?)?;
        self.timing("settle", start);
        let start = Instant::now();
        let image = app.capture_screenshot(window.into())?;
        self.timing("render", start);
        Ok(image)
    }

    fn publish(&self, image: &image::RgbaImage, verify: impl FnOnce() -> Result<()>) -> Result<()> {
        let start = Instant::now();
        let scale = u32::from(self.scale);
        ensure!(
            image.dimensions()
                == (
                    u32::from(self.width) * scale,
                    u32::from(self.height) * scale
                ),
            "Unexpected frame size."
        );
        let mut file = tempfile::Builder::new()
            .suffix(".png")
            .tempfile_in(self.output.parent().context("Missing output directory")?)?;
        PngEncoder::new_with_quality(&mut file, CompressionType::Fast, FilterType::Sub)
            .write_image(
                image,
                image.width(),
                image.height(),
                image::ExtendedColorType::Rgba8,
            )?;
        file.as_file_mut().sync_all()?;
        verify()?;
        file.persist_noclobber(&self.output)?;
        self.timing("save", start);
        Ok(())
    }

    fn settle(
        &self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        desk: Entity<Desk>,
    ) -> Result<()> {
        let started = Instant::now();
        let mut draft = self.draft.as_deref().map(FrameDraft::new);
        let mut settled = 0;
        let mismatch = Rc::new(Cell::new(false));
        let _watch = app.update(|cx| {
            let mismatch = mismatch.clone();
            cx.subscribe(&desk, move |_, event: &DeskEvent, _| {
                if matches!(event, DeskEvent::IdentityMismatch) {
                    mismatch.set(true);
                }
            })
        });
        loop {
            app.run_until_parked();
            ensure!(!mismatch.get(), "The worktree machine changed.");
            let ready = app.update_window(handle.into(), |_, window, cx| {
                let ready = desk.update(cx, |desk, cx| {
                    desk.frame_ready(self, draft.as_mut(), window, cx)
                })?;
                window.simulate_next_frame(cx);
                window.refresh();
                window.draw(cx).clear(cx);
                Ok::<_, anyhow::Error>(ready)
            })??;
            if ready {
                settled += 1;
                if settled >= 4 {
                    return Ok(());
                }
            } else {
                settled = 0;
            }
            ensure!(
                started.elapsed() < Duration::from_secs(45),
                "The requested view did not finish loading."
            );
            let step = Duration::from_millis(32);
            app.advance_clock(step);
            if !ready {
                std::thread::sleep(step);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn request(dir: &tempfile::TempDir) -> Value {
        json!({
            "port":1375, "pid":27, "bootId":"boot", "sidebar":false, "inspector":false,
            "tools":false, "aboveBottom":0, "dark":false, "width":980, "height":670, "scale":1,
            "output":dir.path().join("frame.png"),
            "dimensions":serde_json::from_str::<Value>(include_str!("../../dimensions.json")).unwrap()
        })
    }

    fn read(input: &Value) -> Result<Frame> {
        Frame::read(serde_json::to_vec(input)?.as_slice())
    }

    #[test]
    fn a_changed_server_cannot_publish_a_frame_or_leave_a_partial_file() {
        let dir = tempfile::tempdir().unwrap();
        let frame = read(&request(&dir)).unwrap();
        let pixels = image::RgbaImage::new(980, 670);
        let result = frame.publish(&pixels, || anyhow::bail!("installation changed"));
        assert_eq!(result.unwrap_err().to_string(), "installation changed");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_verified_frame_round_trips_every_channel_and_cannot_replace_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let frame = read(&request(&dir)).unwrap();
        let pixels = image::RgbaImage::from_fn(980, 670, |x, y| {
            image::Rgba([x as u8, y as u8, 173, (x + y) as u8])
        });
        frame.publish(&pixels, || Ok(())).unwrap();
        let next = image::RgbaImage::new(980, 670);
        assert!(frame.publish(&next, || Ok(())).is_err());
        assert_eq!(image::open(&frame.output).unwrap().into_rgba8(), pixels);
    }

    #[test]
    fn the_model_chooser_is_opt_in_and_requires_new_chat_even_without_a_choice() {
        let dir = tempfile::tempdir().unwrap();
        let mut input = request(&dir);
        assert!(!read(&input).unwrap().models);
        input["models"] = json!(true);
        let frame = read(&input).unwrap();
        assert!(frame.models && frame.launch.is_none());

        for (key, value) in [
            ("tab", json!(uuid::Uuid::nil())),
            ("file", json!(uuid::Uuid::nil())),
            ("inspector", json!(true)),
            ("preview", json!(true)),
            ("worked", json!(uuid::Uuid::nil())),
            ("tools", json!(true)),
            ("aboveBottom", json!(1)),
            ("models", json!("true")),
            ("models", Value::Null),
        ] {
            let mut conflict = input.clone();
            conflict[key] = value;
            assert!(read(&conflict).is_err(), "{key}");
        }

        input["draft"] = json!("message");
        input["launch"] = json!({"harness":"studio","model":"small"});
        let frame = read(&input).unwrap();
        assert!(frame.models);
        assert_eq!(frame.launch.unwrap().model, "small");
        assert_eq!(frame.draft.as_deref(), Some("message"));
    }

    #[test]
    fn renderer_accepts_complete_new_chat_choices_only_without_a_tab() {
        let dir = tempfile::tempdir().unwrap();
        let mut request = request(&dir);
        assert!(read(&request).unwrap().draft.is_none());
        request["launch"] = json!({"harness":"studio","model":"small"});
        read(&request).unwrap();
        request["launch"]["effort"] = json!("max");
        read(&request).unwrap();
        for tab in ["tab", "file"] {
            let mut conflict = request.clone();
            conflict[tab] = json!(uuid::Uuid::nil());
            assert!(read(&conflict).is_err());
        }
        for choice in [
            json!({"model":"small"}),
            json!({"harness":"studio"}),
            json!({"effort":"max"}),
            json!({"harness":"studio","model":""}),
            json!({"harness":"studio","model":"small","effort":" max"}),
            json!({"harness":"studio","model":"small","setting":"max"}),
        ] {
            request["launch"] = choice;
            assert!(read(&request).is_err());
        }
    }

    #[test]
    fn drafts_are_bounded_after_json_unescaping_for_new_chat_and_open_chats() {
        let dir = tempfile::tempdir().unwrap();
        let mut input = request(&dir);
        let text = "\t🌿\r\n\"".repeat(2048);
        input["draft"] = json!(text);
        input["launch"] = json!({"harness":"studio","model":"small","effort":"max"});
        assert_eq!(read(&input).unwrap().draft.as_ref(), Some(&text));

        input["tab"] = json!(uuid::Uuid::nil());
        assert!(read(&input).is_err());
        input.as_object_mut().unwrap().remove("launch");
        assert_eq!(read(&input).unwrap().draft.as_ref(), Some(&text));
        for invalid in [
            json!(""),
            json!(text + "a"),
            json!("a\0b"),
            json!(42),
            Value::Null,
        ] {
            input["draft"] = invalid;
            assert!(read(&input).is_err());
        }
    }

    #[test]
    fn file_frames_cannot_accept_drafts_even_when_previewing_markdown() {
        let dir = tempfile::tempdir().unwrap();
        let mut input = request(&dir);
        input["file"] = json!(uuid::Uuid::nil());
        for preview in [false, true] {
            input["preview"] = json!(preview);
            read(&input).unwrap();
            let mut conflict = input.clone();
            conflict["draft"] = json!("draft");
            assert!(read(&conflict).is_err());
        }
    }

    #[test]
    fn renderer_rejects_invalid_utf8_and_oversized_streams_without_echoing_input() {
        let dir = tempfile::tempdir().unwrap();
        let mut input = request(&dir);
        input["draft"] = json!("private!");
        let mut bytes = serde_json::to_vec(&input).unwrap();
        let last = bytes.iter().position(|byte| *byte == b'!').unwrap();
        bytes[last] = 0xff;
        let error = Frame::read(bytes.as_slice()).err().unwrap();
        assert!(!format!("{error:#}").contains("private"));

        let mut bytes = serde_json::to_vec(&input).unwrap();
        bytes.resize(MAX_REQUEST_BYTES + 2, b' ');
        let mut stream = bytes.as_slice();
        let error = Frame::read(&mut stream).err().unwrap();
        assert!(!format!("{error:#}").contains("private"));
        assert_eq!(stream.len(), 1);
    }
}
