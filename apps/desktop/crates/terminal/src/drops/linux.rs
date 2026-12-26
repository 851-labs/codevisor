use super::Payload;
use crate::TerminalPane;
use futures_util::FutureExt;
use gpui::AppContext;
use gpui::{
    AnyWindowHandle, Context, DragMoveEvent, Entity, ExternalPaths, FileDropEvent, MouseUpEvent,
    Task, Window,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

mod selection;

pub(crate) struct Target {
    window: AnyWindowHandle,
    drag: usize,
    request: Task<Option<Payload>>,
}

impl Target {
    pub(crate) fn watch(entity: Entity<TerminalPane>, window: &mut Window) {
        let pane = entity.clone();
        window.on_mouse_event(move |_: &FileDropEvent, phase, _, cx| {
            if phase.capture() {
                pane.update(cx, |pane, _| pane.clear_drop_target());
            }
        });
        window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
            if phase.capture()
                && entity
                    .read(cx)
                    .worker
                    .as_ref()
                    .is_some_and(|w| w.drop_target.is_some())
            {
                let pane = entity.clone();
                cx.defer(move |cx| pane.update(cx, |pane, _| pane.clear_drop_target()));
            }
        });
    }

    fn matches(&self, window: &Window, paths: &ExternalPaths) -> bool {
        self.window == Window::window_handle(window)
            && self.drag == std::ptr::from_ref(paths).addr()
    }
}

impl TerminalPane {
    pub(crate) fn prepare_external_text(
        &mut self,
        event: &DragMoveEvent<ExternalPaths>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let paths = event.drag(cx);
        if !self.can_drop(window)
            || !paths.paths().is_empty()
            || !event.bounds.contains(&event.event.position)
        {
            self.clear_drop_target();
            return;
        }
        let Some(worker) = &mut self.worker else {
            return;
        };
        if worker
            .drop_target
            .as_ref()
            .is_some_and(|target| target.matches(window, paths))
        {
            return;
        }
        if !matches!(
            HasWindowHandle::window_handle(window).map(|h| h.as_raw()),
            Ok(RawWindowHandle::Xcb(_))
        ) {
            return;
        }
        let executor = cx.background_executor().clone();
        worker.drop_target = Some(Target {
            window: Window::window_handle(window),
            drag: std::ptr::from_ref(paths).addr(),
            request: cx.background_spawn(async move { selection::read(executor).await.ok() }),
        });
    }

    pub(crate) fn paste_external_text(
        &mut self,
        paths: &ExternalPaths,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.stop_propagation();
        let Some(target) = self.worker.as_mut().and_then(|w| w.drop_target.take()) else {
            return;
        };
        if target.matches(window, paths)
            && let Some(Some(payload)) = target.request.now_or_never()
        {
            self.paste_drop(payload, window, cx);
        }
    }
}
