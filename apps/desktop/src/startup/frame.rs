use crate::{
    desk::{Connection, Desk},
    profile::Profile,
    shell::frame_machine,
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use desktop_notifications::ChatNotificationManager;
use gpui::{AppContext as _, Entity, HeadlessAppContext, WindowHandle, px, size};
use gpui_component::Root;
use serde::Deserialize;
use std::{
    io::{self, Read},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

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
    pub launch: Option<LaunchChoice>,
    #[serde(default)]
    pub preview: bool,
    pub worked: Option<uuid::Uuid>,
    pub tools: bool,
    pub above_bottom: u16,
    pub sidebar: bool,
    pub inspector: bool,
    dark: bool,
    width: u16,
    height: u16,
    scale: u8,
    output: PathBuf,
    dimensions: desktop_ui::Dimensions,
}

pub fn render() -> Result<()> {
    let spec: Frame = serde_json::from_reader(io::stdin().lock().take(8192))?;
    spec.validate()?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let connection = runtime.block_on(spec.connection())?;
    let scratch = tempfile::tempdir()?;
    let (result, writer) = {
        let _guard = runtime.enter();
        let (profile, writer) = Profile::open(scratch.path().join("client"))?;
        (spec.render(profile, connection), writer)
    };
    runtime.block_on(writer.finish());
    result
}

impl Frame {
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
        if let Some(choice) = &self.launch {
            ensure!(
                self.tab.is_none() && self.file.is_none(),
                "Model options require New Chat."
            );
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

    fn render(&self, profile: Profile, connection: Connection) -> Result<()> {
        let mut app = HeadlessAppContext::with_platform(
            gpui_platform::current_platform(true).text_system(),
            Arc::new(gpui_kit_assets::AllAssets),
            gpui_platform::current_headless_renderer,
        );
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
        self.settle(&mut app, window, desk.context("Missing worktree window")?)?;
        let image = app.capture_screenshot(window.into())?;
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
        image.save(file.path())?;
        file.as_file_mut().sync_all()?;
        file.persist_noclobber(&self.output)?;
        Ok(())
    }

    fn settle(
        &self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
        desk: Entity<Desk>,
    ) -> Result<()> {
        let started = Instant::now();
        let mut settled = 0;
        loop {
            app.run_until_parked();
            let ready = app.update_window(handle.into(), |_, window, cx| {
                let ready = desk.update(cx, |desk, cx| desk.frame_ready(self, window, cx))?;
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
            std::thread::sleep(step);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn renderer_accepts_complete_new_chat_choices_only_without_a_tab() {
        let dir = tempfile::tempdir().unwrap();
        let input = json!({
            "port":1375, "pid":27, "bootId":"boot", "sidebar":false, "inspector":false,
            "tools":false, "aboveBottom":0, "dark":false, "width":980, "height":670, "scale":1,
            "output":dir.path().join("frame.png"),
            "dimensions":serde_json::from_str::<Value>(include_str!("../../dimensions.json")).unwrap()
        });
        let validate =
            |input: Value| -> Result<()> { serde_json::from_value::<Frame>(input)?.validate() };
        validate(input.clone()).unwrap();
        let mut request = input;
        request["launch"] = json!({"harness":"studio","model":"small"});
        validate(request.clone()).unwrap();
        request["launch"]["effort"] = json!("max");
        validate(request.clone()).unwrap();
        for tab in ["tab", "file"] {
            let mut conflict = request.clone();
            conflict[tab] = json!(uuid::Uuid::nil());
            assert!(validate(conflict).is_err());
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
            assert!(validate(request.clone()).is_err());
        }
    }
}
