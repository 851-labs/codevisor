use super::{Background, Markup, export};
use desktop_media::preview::{Snapshot, Viewer};
use desktop_ui::run_in;
use gpui::{Context, Entity, Image, Task, Window};

pub(super) struct Model {
    viewer: Entity<Viewer>,
    phase: Phase,
}

enum Phase {
    Still,
    Preparing { _task: Task<()> },
    Moving,
    Capturing { _task: Task<()> },
}

#[derive(Clone, Copy)]
pub(super) enum Resume {
    Draw,
    History(bool),
    Export,
}

impl Model {
    pub fn new(viewer: Entity<Viewer>, cx: &mut Context<Markup>) -> Self {
        cx.on_release(|editor, cx| {
            if let Some(model) = &editor.model
                && !matches!(model.phase, Phase::Still)
            {
                model.viewer.update(cx, Viewer::clear_model_marks);
            }
        })
        .detach();
        Self {
            viewer,
            phase: Phase::Still,
        }
    }

    fn busy(&self) -> bool {
        matches!(
            self.phase,
            Phase::Preparing { .. } | Phase::Capturing { .. }
        )
    }

    fn moving(&self) -> bool {
        matches!(self.phase, Phase::Moving)
    }
}

impl Markup {
    pub(super) fn model_busy(&self) -> bool {
        self.model.as_ref().is_some_and(Model::busy)
    }

    pub(super) fn moving(&self) -> bool {
        self.model.as_ref().is_some_and(Model::moving)
    }

    pub(super) fn moving_view(&self) -> Option<Entity<Viewer>> {
        let model = self.model.as_ref()?;
        model.moving().then(|| model.viewer.clone())
    }

    pub(super) fn toggle_move(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.moving() {
            self.finish_move(Resume::Draw, window, cx);
            return;
        }
        if self.model_busy() || self.exporting.is_some() || self.drawing.active() {
            return;
        }
        let (Some(model), Some(image)) = (&mut self.model, self.background.image()) else {
            return;
        };
        let size = image.size(0);
        self.error = None;
        let marks = self.drawing.marks.clone();
        let work = async move {
            tokio::task::spawn_blocking(move || {
                export::layer(size.width.0 as u32, size.height.0 as u32, &marks)
            })
            .await?
        };
        model.phase = Phase::Preparing {
            _task: run_in(window, cx, work, Self::show_marks),
        };
        cx.notify();
    }

    fn show_marks(
        &mut self,
        result: anyhow::Result<Image>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Ok(layer) = result else {
            self.model_failed(cx);
            return;
        };
        if self.active_add(cx).is_none() {
            self.model_failed(cx);
            return;
        }
        let Some(model) = &mut self.model else {
            return;
        };
        let show = model
            .viewer
            .update(cx, |viewer, cx| viewer.show_model_marks(layer, cx));
        let task = run_in(window, cx, show, |editor, result, _, cx| {
            if result.is_ok()
                && editor.active_add(cx).is_some()
                && let Some(model) = &mut editor.model
            {
                model.phase = Phase::Moving;
            } else {
                editor.model_failed(cx);
            }
        });
        model.phase = Phase::Preparing { _task: task };
    }

    fn model_failed(&mut self, cx: &mut Context<Self>) {
        if let Some(model) = &mut self.model {
            model.viewer.update(cx, Viewer::clear_model_marks);
            model.phase = Phase::Still;
        }
        self.error = Some("Couldn’t move the model. Your marks are still here.".into());
    }

    pub(super) fn finish_move(
        &mut self,
        resume: Resume,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(model) = self.model.as_mut().filter(|model| model.moving()) else {
            return;
        };
        let Some(capture) = model.viewer.read(cx).capture_model() else {
            self.model_failed(cx);
            cx.notify();
            return;
        };
        self.error = None;
        let task = run_in(
            window,
            cx,
            capture.render(),
            move |editor, result, window, cx| {
                editor.resume_drawing(result, resume, window, cx);
            },
        );
        model.phase = Phase::Capturing { _task: task };
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn resume_drawing(
        &mut self,
        result: anyhow::Result<Snapshot>,
        resume: Resume,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.active_add(cx).is_none() {
            self.model_failed(cx);
            return;
        }
        let (Some(model), Background::Captured(previous)) = (&mut self.model, &mut self.background)
        else {
            return;
        };
        let Some(snapshot) = result
            .ok()
            .filter(|s| s.image.size(0) == previous.image.size(0))
        else {
            model.phase = Phase::Moving;
            self.error = Some("Couldn’t capture this angle. Try moving the model again.".into());
            return;
        };
        model.viewer.update(cx, Viewer::clear_model_marks);
        model.phase = Phase::Still;
        cx.drop_image(std::mem::replace(previous, snapshot).image, None);
        match resume {
            Resume::Draw => {}
            Resume::History(redo) => self.edit_history(redo, window, cx),
            Resume::Export => self.export(window, cx),
        }
    }
}
