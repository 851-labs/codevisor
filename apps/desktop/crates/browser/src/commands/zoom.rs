use crate::BrowserPane;
use gpui::{Context, Subscription, Task, Window};
use std::time::Duration;

pub(crate) struct ZoomPopover {
    _activation: Subscription,
    dismissal: Option<Task<()>>,
}

impl ZoomPopover {
    fn new(window: &mut Window, cx: &mut Context<BrowserPane>) -> Self {
        let activation = cx.observe_window_activation(window, |pane, window, cx| {
            if !window.is_window_active() {
                pane.dismiss_zoom(cx);
            }
        });
        Self {
            _activation: activation,
            dismissal: Some(Self::timer(cx)),
        }
    }

    fn timer(cx: &mut Context<BrowserPane>) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(3)).await;
            let _ = weak.update(cx, |pane, cx| pane.dismiss_zoom(cx));
        })
    }
}

impl BrowserPane {
    pub(super) fn show_zoom(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(controls) = &mut self.controls else {
            return;
        };
        match &mut controls.zoom_popover {
            None => controls.zoom_popover = Some(ZoomPopover::new(window, cx)),
            Some(popover) if popover.dismissal.is_some() => {
                popover.dismissal = Some(ZoomPopover::timer(cx));
            }
            Some(_) => {}
        }
    }

    pub(crate) fn hover_zoom(&mut self, hovering: bool, cx: &mut Context<Self>) {
        if let Some(popover) = self.controls.as_mut().and_then(|c| c.zoom_popover.as_mut()) {
            popover.dismissal = (!hovering).then(|| ZoomPopover::timer(cx));
        }
    }

    pub(crate) fn dismiss_zoom(&mut self, cx: &mut Context<Self>) {
        if let Some(c) = &mut self.controls
            && c.zoom_popover.take().is_some()
        {
            cx.notify();
        }
    }
}
