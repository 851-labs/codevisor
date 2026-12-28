mod controls;
mod find;
mod open_image;
mod settings;
mod settle;
mod tab;
mod variants;

use crate::{
    desk::{Connection, Desk},
    profile::Profile,
    shell::frame_machine,
};
use anyhow::{Context as _, Result, ensure};
pub(crate) use controls::FileLayout;
use controls::target_uuid;
use desktop_chat::FrameDraft;
use desktop_core::{Client, navigation::Navigation, sync::verified_navigation};
use desktop_inspector::InspectorTab;
use desktop_notifications::ChatNotificationManager;
use desktop_projects::ProjectPicker;
pub(crate) use find::FrameFind;
use gpui::{AppContext as _, HeadlessAppContext, px, size};
use gpui_component::Root;
pub(crate) use open_image::{ImageTab, OpenImage, RegisteredFile};
use serde::Deserialize;
use settle::FrameDesk;
pub(crate) use settle::{FrameOverlay, FramePalette, FrameRename};
use std::{
    cell::OnceCell,
    io::{self, Read},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
pub(crate) use tab::{NewTab, TabCheckout, TabLayout, TabView};
use tokio::runtime::{Builder, Runtime};

const FRAME_STEP: Duration = Duration::from_millis(32);
const MAX_FRAME_BYTES: usize = 8 * 1024;
const MAX_DRAFT_BYTES: usize = 16 * 1024;
const MAX_REQUEST_BYTES: usize = MAX_FRAME_BYTES + 6 * MAX_DRAFT_BYTES;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LaunchChoice {
    pub harness: String,
    pub model: String,
    pub effort: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Frame {
    port: u16,
    pid: u32,
    boot_id: String,
    #[serde(default)]
    settings: bool,
    section: Option<settings::Section>,
    #[serde(default)]
    pub bots: bool,
    #[serde(default)]
    pub palette: bool,
    #[serde(default, deserialize_with = "input_text")]
    pub palette_query: Option<String>,
    #[serde(default)]
    pub rename: bool,
    #[serde(default)]
    pub go_to_line: bool,
    #[serde(default, deserialize_with = "target_uuid")]
    pub thread: Option<uuid::Uuid>,
    #[serde(skip)]
    pub thread_reader: OnceCell<gpui::EntityId>,
    pub tab: Option<uuid::Uuid>,
    pub file: Option<uuid::Uuid>,
    #[serde(default, deserialize_with = "open_image::request")]
    pub open_image: Option<OpenImage>,
    #[serde(skip)]
    pub registered_file: RegisteredFile,
    #[serde(default, deserialize_with = "target_uuid")]
    split_with: Option<uuid::Uuid>,
    #[serde(default, deserialize_with = "target_uuid")]
    float_with: Option<uuid::Uuid>,
    #[serde(default, deserialize_with = "tab::placement")]
    new_tab: Option<NewTab>,
    #[serde(default, deserialize_with = "tab::placement")]
    side_chat: Option<NewTab>,
    #[serde(skip)]
    pub new_tab_view: OnceCell<TabView>,
    #[serde(skip)]
    pub pane_focus: OnceCell<gpui::FocusHandle>,
    #[serde(default, deserialize_with = "target_uuid")]
    pub archive: Option<uuid::Uuid>,
    #[serde(default)]
    pub models: bool,
    #[serde(default)]
    pub parameters: bool,
    #[serde(default)]
    pub projects: bool,
    #[serde(default, deserialize_with = "target_uuid")]
    pub project: Option<uuid::Uuid>,
    #[serde(default)]
    pub locations: bool,
    #[serde(skip)]
    project_folder: Option<Arc<controls::ProjectFolder>>,
    #[serde(skip)]
    pub project_launcher: OnceCell<gpui::EntityId>,
    #[serde(skip)]
    pub new_chat_picker: OnceCell<gpui::EntityId>,
    #[serde(default)]
    pub opening: bool,
    pub attachment: Option<PathBuf>,
    #[serde(default)]
    pub lightbox: bool,
    pub launch: Option<LaunchChoice>,
    #[serde(default, deserialize_with = "input_text")]
    draft: Option<String>,
    #[serde(default, deserialize_with = "input_text")]
    find: Option<String>,
    #[serde(default)]
    pub preview: bool,
    pub worked: Option<uuid::Uuid>,
    pub tools: bool,
    #[serde(default, deserialize_with = "controls::tool_result")]
    pub tool_result: Option<desktop_transcript::FrameToolResult>,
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
    #[serde(default)]
    variants: Vec<variants::Variant>,
}

#[derive(Deserialize)]
struct EventCursor {
    cursor: u64,
}

impl EventCursor {
    fn verify(self, expected: u64) -> Result<()> {
        ensure!(
            self.cursor == expected,
            "The worktree changed during capture. Capture the frame again."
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

fn input_text<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

pub fn render() -> Result<()> {
    let start = Instant::now();
    let mut spec = Frame::read(io::stdin().lock())?;
    if spec.settings {
        return spec.render_settings(start);
    }
    let runtime = spec.runtime()?;
    let connection = runtime.block_on(spec.connection())?;
    let client = connection.client.clone();
    let machine = connection.machine.clone();
    let navigation = if spec.uses_snapshot() {
        Some(runtime.block_on(verified_navigation(client.clone(), &connection.machine))?)
    } else {
        None
    };
    let project = spec
        .project
        .map(|id| {
            runtime.block_on(ProjectPicker::load_frame_project(
                &client,
                &connection.machine,
                id,
                spec.locations,
            ))
        })
        .transpose()?;
    let cursor = navigation
        .as_ref()
        .map(|nav| nav.event_cursor)
        .or_else(|| project.as_ref().map(|project| project.cursor));
    if let Some(project) = &project {
        spec.project_folder = Some(Arc::new(controls::ProjectFolder::open(&project.directory)?));
    }
    spec.timing("connect", start);
    let scratch = tempfile::tempdir()?;
    let (result, writer) = {
        let _guard = runtime.enter();
        let (mut profile, writer) = Profile::open(scratch.path().join("client"))?;
        profile.drafts.isolate_for_frame();
        (
            spec.render(profile, connection, navigation, project, &runtime),
            writer,
        )
    };
    runtime.block_on(writer.finish());
    let images = result?;
    let save = Instant::now();
    for (index, image) in images.into_iter().enumerate() {
        let publish = image.publish(|| {
            if let Some(folder) = &spec.project_folder {
                folder.verify()?;
            }
            if let Some(tab) = spec.new_tab_view.get() {
                tab.verify_folder()?;
            }
            runtime.block_on(async {
                if let Some(expected) = cursor {
                    client
                        .get::<EventCursor>("/v1/events/cursor")
                        .await
                        .context("Cannot confirm the worktree revision.")?
                        .verify(expected)?;
                }
                client
                    .verify_connection()
                    .await
                    .context("The worktree machine changed before capture finished.")
            })?;
            runtime.block_on(spec.verify_images(&client, &machine))
        });
        if index == 0 {
            publish?;
        } else {
            publish.with_context(|| {
                format!("Could not save variant {index}. {index} image(s) already saved.")
            })?;
        }
    }
    spec.timing("publish", save);
    spec.timing("total", start);
    Ok(())
}

impl Frame {
    fn runtime(&self) -> Result<Runtime> {
        if self.uses_snapshot() {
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

    pub(crate) fn inspector_tab(&self) -> Option<InspectorTab> {
        if self.info {
            return Some(InspectorTab::Info);
        }
        self.inspector.then_some(InspectorTab::Files)
    }

    pub(crate) fn inspector_drawer(&self) -> bool {
        self.inspector_tab().is_some() && self.width < Desk::INSPECTOR_DOCK_WIDTH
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
        if let Some(image) = &frame.open_image {
            image.validate_request(&frame, &bytes)?;
        }
        frame.validate()?;
        Ok(frame)
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            variants::valid_size(self.width, self.height, self.scale),
            "Invalid frame dimensions."
        );
        ensure!(self.dimensions.valid(), "Invalid desktop dimensions.");
        self.validate_palette_query()?;
        if self.settings {
            return self.validate_settings();
        }
        ensure!(self.section.is_none(), "Choose a Settings window first.");
        self.validate_controls()?;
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
                !self.wants_picker()
                    && self.launch.is_some()
                    && (self.attachment.is_some()
                        || self
                            .draft
                            .as_ref()
                            .is_some_and(|text| !text.trim().is_empty())),
                "Opening needs a New Chat draft and model selection."
            );
        }
        if self.wants_picker() || self.launch.is_some() {
            ensure!(
                self.tab.is_none() && self.file.is_none(),
                "Pickers and model options require New Chat."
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
        self.validate_reading()?;
        self.validate_displays()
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

    fn set_appearance(&self, cx: &mut gpui::App) {
        crate::appearance::set(if self.dark { "dark" } else { "light" }, cx);
        gpui_component::Theme::update(cx, |theme| {
            theme.cursor_blink = gpui_component::input::CursorBlink::steady();
        });
        desktop_ui::material::settle_scrollbars(cx);
    }

    fn headless(&self) -> HeadlessAppContext {
        let mut app = HeadlessAppContext::with_platform(
            gpui_platform::current_platform(true).text_system(),
            Arc::new(gpui_kit_assets::AllAssets),
            gpui_platform::current_headless_renderer,
        );
        app.allow_parking();
        app.update(|cx| {
            gpui_component::init(cx);
            cx.set_global(self.dimensions);
        });
        app
    }

    fn render(
        &self,
        profile: Profile,
        connection: Connection,
        navigation: Option<Navigation>,
        project: Option<impl gpui::Global>,
        runtime: &Runtime,
    ) -> Result<Vec<variants::Image>> {
        let start = Instant::now();
        let mut app = self.headless();
        app.update(|cx| {
            cx.set_global(profile.preferences.project_choices.clone());
            if let Some(project) = project {
                cx.set_global(project);
            }
            desktop_bots::MachineFavorites::install(&profile.dir, cx);
            super::previews::install(cx);
            #[cfg(target_os = "linux")]
            crate::confirm::prompt::install(cx);
            crate::desk::menu::install(cx);
            self.set_appearance(cx);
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
                Some(nav) => view.update(cx, |desk, cx| {
                    desk.begin_snapshot_frame(self, nav, window, cx)
                }),
                None => Ok(()),
            };
            desk = Some(setup.map(|_| observed));
            cx.new(|cx| Root::new(view, window, cx))
        })?;
        let mut desk = desk.context("Missing worktree window")??;
        app.simulate_window_scale_factor_change(window.into(), f32::from(self.scale));
        if self.wants_picker() || self.opens_desk_overlay() || self.changes_layout() {
            app.update_window(window.into(), |_, window, _| window.activate_window())?;
            app.run_until_parked();
        }
        app.update_window(window.into(), |_, window, cx| {
            window.simulate_mouse_move(gpui::point(px(-1.), px(-1.)), cx);
        })?;
        self.timing("initialize", start);
        self.capture(
            &mut app,
            window,
            variants::Surface::Worktree(&mut desk, runtime),
        )
    }
}

#[cfg(test)]
mod tests;
