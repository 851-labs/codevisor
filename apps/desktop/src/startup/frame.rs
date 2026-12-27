mod settle;

use crate::{
    desk::{Connection, Desk},
    profile::Profile,
    shell::frame_machine,
};
use anyhow::{Context as _, Result, ensure};
use desktop_chat::FrameDraft;
use desktop_core::{Client, navigation::Navigation, sync::verified_navigation};
use desktop_inspector::InspectorTab;
use desktop_notifications::ChatNotificationManager;
use gpui::{AppContext as _, HeadlessAppContext, px, size};
use gpui_component::Root;
use image::{
    ImageEncoder as _,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde::Deserialize;
use settle::FrameDesk;
pub(crate) use settle::FramePalette;
use std::{
    cell::OnceCell,
    io::{self, Read},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::runtime::{Builder, Runtime};

const FRAME_STEP: Duration = Duration::from_millis(32);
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
    #[serde(default)]
    pub bots: bool,
    #[serde(default)]
    pub palette: bool,
    #[serde(default, deserialize_with = "thread_id")]
    pub thread: Option<uuid::Uuid>,
    #[serde(skip)]
    pub thread_reader: OnceCell<gpui::EntityId>,
    pub tab: Option<uuid::Uuid>,
    pub file: Option<uuid::Uuid>,
    #[serde(default)]
    pub models: bool,
    #[serde(default)]
    pub opening: bool,
    pub attachment: Option<PathBuf>,
    #[serde(default)]
    pub lightbox: bool,
    pub launch: Option<LaunchChoice>,
    #[serde(default, deserialize_with = "draft_text")]
    draft: Option<String>,
    #[serde(default)]
    pub preview: bool,
    pub worked: Option<uuid::Uuid>,
    pub tools: bool,
    pub above_bottom: u16,
    pub sidebar: bool,
    #[serde(default)]
    pub sidebar_drawer: bool,
    inspector: bool,
    #[serde(default)]
    pub info: bool,
    dark: bool,
    #[serde(default)]
    timings: bool,
    width: u16,
    height: u16,
    scale: u8,
    output: PathBuf,
    dimensions: desktop_ui::Dimensions,
}

#[derive(Deserialize)]
struct EventCursor {
    cursor: u64,
}

impl EventCursor {
    fn verify(self, expected: u64) -> Result<()> {
        ensure!(
            self.cursor == expected,
            "The worktree changed while loading Bots. Capture the frame again."
        );
        Ok(())
    }
}

fn frame_delay(ready: bool, elapsed: Duration) -> Duration {
    if ready {
        Duration::ZERO
    } else {
        FRAME_STEP.saturating_sub(elapsed)
    }
}

fn draft_text<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

fn thread_id<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<uuid::Uuid>, D::Error> {
    let value = String::deserialize(input)?;
    let id = uuid::Uuid::try_parse(&value).map_err(serde::de::Error::custom)?;
    if !value.eq_ignore_ascii_case(&id.to_string()) {
        return Err(serde::de::Error::custom("Expected a UUID for --thread."));
    }
    Ok(Some(id))
}

pub fn render() -> Result<()> {
    let start = Instant::now();
    let spec = Frame::read(io::stdin().lock())?;
    let runtime = spec.runtime()?;
    let connection = runtime.block_on(spec.connection())?;
    let client = connection.client.clone();
    let navigation = if spec.bots {
        Some(runtime.block_on(verified_navigation(client.clone(), &connection.machine))?)
    } else {
        None
    };
    let cursor = navigation.as_ref().map(|nav| nav.event_cursor);
    spec.timing("connect", start);
    let scratch = tempfile::tempdir()?;
    let (result, writer) = {
        let _guard = runtime.enter();
        let (mut profile, writer) = Profile::open(scratch.path().join("client"))?;
        profile.drafts.isolate_for_frame();
        (
            spec.render(profile, connection, navigation, &runtime),
            writer,
        )
    };
    runtime.block_on(writer.finish());
    spec.publish(&result?, || {
        runtime.block_on(async {
            if let Some(expected) = cursor {
                client
                    .get::<EventCursor>("/v1/events/cursor")
                    .await
                    .context("Cannot confirm the worktree revision for Bots.")?
                    .verify(expected)?;
            }
            client
                .verify_connection()
                .await
                .context("The worktree machine changed before capture finished.")
        })
    })
}

impl Frame {
    fn runtime(&self) -> Result<Runtime> {
        if self.bots {
            return Ok(Builder::new_current_thread().enable_all().build()?);
        }
        Ok(Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?)
    }

    pub(crate) fn matches_worktree(&self, client: &Client) -> bool {
        client.is_worktree_preview()
            && client.base_url() == format!("http://127.0.0.1:{}", self.port)
            && client.development_boot() == Some((self.pid, self.boot_id.as_str()))
    }

    pub(crate) fn sidebar_visible(&self) -> bool {
        self.sidebar && (self.width >= Desk::SIDEBAR_DOCK_WIDTH || self.sidebar_drawer)
    }

    pub(crate) fn inspector_tab(&self) -> Option<InspectorTab> {
        if self.info {
            return Some(InspectorTab::Info);
        }
        self.inspector.then_some(InspectorTab::Files)
    }

    pub(crate) fn inspector_drawer(&self) -> bool {
        self.inspector_tab().is_some() && self.width < Desk::INSPECTOR_DOCK_WIDTH
    }

    pub(crate) fn has_draft(&self) -> bool {
        self.draft.is_some() || self.attachment.is_some()
    }

    fn frame_draft(&self) -> Option<FrameDraft<'_>> {
        let text = self.draft.as_deref();
        if self.bots
            && let Some(path) = &self.attachment
        {
            return Some(FrameDraft::with_image(text, path));
        }
        text.map(FrameDraft::new)
    }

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
        let code_controls = self.worked.is_some()
            || self.above_bottom != 0
            || self.tools
            || self.models
            || self.opening
            || self.lightbox
            || self.preview
            || self.inspector;
        if self.palette {
            ensure!(
                !code_controls
                    && self.thread.is_none()
                    && !self.has_draft()
                    && !self.info
                    && !self.sidebar_drawer,
                "--palette requires a plain chat, file, New Chat or Bots frame."
            );
        }
        ensure!(
            self.thread.is_none() || self.bots,
            "--thread requires --worktree --bots."
        );
        if self.bots {
            ensure!(
                self.thread.is_none() || !self.has_draft(),
                "--thread cannot be used with --draft-stdin or --attachment."
            );
            let code_target = self.tab.is_some() || self.file.is_some() || self.launch.is_some();
            ensure!(
                !code_target && !code_controls,
                "Bots cannot be combined with Code frame controls."
            );
        }
        if self.info {
            ensure!(!self.inspector, "--info cannot be used with --inspector.");
            ensure!(
                self.bots || self.tab.is_some() || self.file.is_some(),
                "--info requires a tab or Bots."
            );
        }
        if self.sidebar_drawer {
            ensure!(
                self.width < Desk::SIDEBAR_DOCK_WIDTH,
                "The sidebar drawer needs a width below {} points.",
                Desk::SIDEBAR_DOCK_WIDTH
            );
            ensure!(
                self.sidebar && self.inspector_tab().is_none(),
                "The sidebar drawer requires the sidebar enabled and the inspector closed."
            );
            ensure!(
                !self.models && !self.lightbox,
                "The sidebar drawer cannot open with the model chooser or lightbox."
            );
        }
        ensure!(
            !self.preview || self.file.is_some(),
            "Preview needs a file."
        );
        ensure!(self.tab.is_none() || self.file.is_none(), "Choose one tab.");
        if let Some(draft) = &self.draft {
            ensure!(
                self.file.is_none() && !self.preview,
                "Drafts require New Chat, a chat tab or Bots."
            );
            ensure!(
                (1..=MAX_DRAFT_BYTES).contains(&draft.len()) && !draft.contains('\0'),
                "Expected 1 to {MAX_DRAFT_BYTES} bytes of UTF-8 draft text without NUL."
            );
        }
        ensure!(
            !self.lightbox || self.opening && self.attachment.is_some(),
            "The lightbox needs an opening attachment."
        );
        if let Some(path) = &self.attachment {
            ensure!(
                self.tab.is_none()
                    && self.file.is_none()
                    && path.is_absolute()
                    && path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
                        matches!(e.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg")
                    })
                    && path.symlink_metadata().is_ok_and(
                        |m| m.is_file() && (1..=FrameDraft::MAX_IMAGE_BYTES).contains(&m.len())
                    ),
                "Choose a single local PNG or JPEG up to 8 MiB for New Chat or Bots."
            );
        }
        if self.opening {
            ensure!(
                !self.models
                    && self.launch.is_some()
                    && (self.attachment.is_some()
                        || self
                            .draft
                            .as_ref()
                            .is_some_and(|text| !text.trim().is_empty())),
                "Opening needs a New Chat draft and model selection."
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

    fn render(
        &self,
        profile: Profile,
        connection: Connection,
        navigation: Option<Navigation>,
        runtime: &Runtime,
    ) -> Result<image::RgbaImage> {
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
            let observed = FrameDesk::observe(view.clone(), self, cx);
            let setup = match navigation {
                Some(nav) => {
                    view.update(cx, |desk, cx| desk.begin_bots_frame(self, nav, window, cx))
                }
                None => Ok(()),
            };
            desk = Some(setup.map(|_| observed));
            cx.new(|cx| Root::new(view, window, cx))
        })?;
        let mut desk = desk.context("Missing worktree window")??;
        app.simulate_window_scale_factor_change(window.into(), f32::from(self.scale));
        app.update_window(window.into(), |_, window, cx| {
            window.simulate_mouse_move(gpui::point(px(-1.), px(-1.)), cx);
        })?;
        self.timing("initialize", start);
        let start = Instant::now();
        desk.settle(&mut app, window, runtime)?;
        self.timing("settle", start);
        let start = Instant::now();
        let image = app.capture_screenshot(window.into())?;
        desk.check()?;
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
}

#[cfg(test)]
mod tests;
