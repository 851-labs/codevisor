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

#[derive(Default)]
struct FrameWork {
    passes: u32,
    tasks: Duration,
    check: Duration,
    paint: Duration,
    wait: Duration,
}

impl FrameWork {
    fn report(&self) {
        eprintln!(
            "frame passes {} tasks {}ms check {}ms paint {}ms wait {}ms",
            self.passes,
            self.tasks.as_millis(),
            self.check.as_millis(),
            self.paint.as_millis(),
            self.wait.as_millis(),
        );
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
        let (mut profile, writer) = Profile::open(scratch.path().join("client"))?;
        profile.drafts.isolate_for_frame();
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
        if self.sidebar_drawer {
            ensure!(
                self.width < Desk::SIDEBAR_DOCK_WIDTH,
                "The sidebar drawer needs a width below {} points.",
                Desk::SIDEBAR_DOCK_WIDTH
            );
            ensure!(
                self.sidebar && !self.inspector,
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
                "Drafts require New Chat or a chat tab."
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
                    && path
                        .symlink_metadata()
                        .is_ok_and(|m| { m.is_file() && (1..=8 * 1024 * 1024).contains(&m.len()) }),
                "Choose a single local PNG or JPEG up to 8 MiB for New Chat."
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
        let mut work = FrameWork::default();
        loop {
            work.passes += 1;
            let pass = Instant::now();
            app.run_until_parked();
            let parked = Instant::now();
            work.tasks += parked - pass;
            ensure!(!mismatch.get(), "The worktree machine changed.");
            let ready = app.update_window(handle.into(), |_, window, cx| {
                let ready = desk.update(cx, |desk, cx| {
                    desk.frame_ready(self, draft.as_mut(), window, cx)
                })?;
                let checked = Instant::now();
                work.check += checked - parked;
                window.simulate_next_frame(cx);
                window.refresh();
                window.draw(cx).clear(cx);
                work.paint += checked.elapsed();
                Ok::<_, anyhow::Error>(ready)
            })??;
            if ready {
                settled += 1;
                if settled >= 4 {
                    if self.timings {
                        work.report();
                    }
                    return Ok(());
                }
            } else {
                settled = 0;
            }
            ensure!(
                started.elapsed() < Duration::from_secs(45),
                "The requested view did not finish loading."
            );
            let advance = Instant::now();
            app.advance_clock(FRAME_STEP);
            work.tasks += advance.elapsed();
            let delay = frame_delay(ready, pass.elapsed());
            if !delay.is_zero() {
                let start = Instant::now();
                std::thread::sleep(delay);
                work.wait += start.elapsed();
            }
        }
    }
}

#[cfg(test)]
mod tests;
