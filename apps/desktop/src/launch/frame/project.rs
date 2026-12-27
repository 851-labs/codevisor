use super::{Control, Frame, Launcher, Menu};
use crate::launch::Target;
use anyhow::{Context as _, Result, ensure};
use desktop_projects::ProjectPicker;
use gpui::{Context, Window};
use uuid::Uuid;

impl Launcher {
    pub(super) fn prepare_frame_project(
        &mut self,
        id: Uuid,
        spec: &Frame,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let frame = ProjectPicker::frame_project(&self.client, id, cx)?;
        spec.verify_frame_folder(&frame.directory)?;
        ensure!(
            self.draft.store.memory_only()
                && self.draft.machine == self.draft.owner
                && self.draft.destination.is_none()
                && self.draft.sandbox.is_none()
                && self.fleet.route(&self.draft.machine).is_some_and(|route| {
                    route.client.connection_id() == self.client.connection_id()
                        && self.client.is_local_installation(&route.machine)
                }),
            "Expected an isolated New Chat on the local worktree machine."
        );
        if let Some(launcher) = spec.project_launcher.get() {
            ensure!(
                *launcher == cx.entity_id()
                    && matches!(&self.draft.target, Target::Project(selection, directory)
                        if *selection == frame.selection && *directory == frame.directory)
                    && self.cwd() == Some(frame.directory.path.as_str())
                    && self.resolving.is_none()
                    && !self.catalog.stale(),
                "The selected New Chat project or model catalog changed."
            );
            return Ok(true);
        }

        ensure!(
            matches!(self.draft.target, Target::Scratch)
                && self.resolving.is_none()
                && self.menu.is_none()
                && self.cwd().is_none(),
            "Expected a fresh New Chat before selecting --project."
        );
        let target = self
            .draft
            .target
            .activated(frame.selection.clone(), Some(frame.directory.clone()));
        if !spec.models
            && let Some(choice) = &spec.launch
        {
            self.draft.preferred = Some((choice.harness.clone(), choice.model.clone()));
        }
        spec.project_launcher
            .set(cx.entity_id())
            .map_err(|_| anyhow::anyhow!("The project was already selected."))?;
        self.apply_target(target, cx);
        Ok(false)
    }

    pub(super) fn open_frame_project_picker(
        &mut self,
        control: Control,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let target = self
            .draft
            .target
            .picker(control)
            .context("The selected project cannot open this menu.")?;
        let picker = ProjectPicker::open_project_frame(&self.client, target, window, cx)?;
        self.dismiss_commands(cx);
        self.menu = Some(Menu::Picker(control, picker));
        cx.notify();
        Ok(())
    }
}
