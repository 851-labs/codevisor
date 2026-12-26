#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::drops;
use crate::{
    Recovery, TerminalEvent, TerminalPane, clipboard,
    engine::{Command, Engine, Update},
    protocol::Session,
    screen::Viewport,
};
use async_channel::Sender;
use gpui::{Context, Task};
use tokio::{sync::oneshot, task::JoinHandle};

pub(super) struct Worker {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(super) drop_target: Option<drops::Target>,
    pub(super) commands: Sender<Command>,
    pub(super) start: Option<oneshot::Sender<Viewport>>,
    pub(super) job: Option<JoinHandle<()>>,
    _updates: Task<()>,
}

impl Worker {
    pub(super) fn new(session: Session, cx: &mut Context<TerminalPane>) -> Self {
        let (start, viewport) = oneshot::channel();
        let (commands, rx) = async_channel::unbounded();
        let (updates, responses) = async_channel::bounded(8);
        let job = desktop_core::spawn(async move {
            if let Err(error) = session.validate() {
                let _ = updates.send(Update::Status(Some(error.to_string()))).await;
                return;
            }
            let Ok(viewport) = viewport.await else {
                return;
            };
            Engine::new(session, viewport, updates).run(rx).await;
        });
        let task = cx.spawn(async move |this, cx| {
            while let Ok(update) = responses.recv().await {
                if this.update(cx, |pane, cx| pane.update(update, cx)).is_err() {
                    break;
                }
            }
        });
        Self {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            drop_target: None,
            commands,
            start: Some(start),
            job: Some(job),
            _updates: task,
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(job) = &self.job {
            job.abort();
        }
    }
}

impl TerminalPane {
    pub(super) fn clear_drop_target(&mut self) {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if let Some(worker) = &mut self.worker {
            worker.drop_target = None;
        }
    }

    pub(super) fn update(&mut self, update: Update, cx: &mut Context<Self>) {
        match update {
            Update::Screen(screen) => {
                if self
                    .screen
                    .as_ref()
                    .is_none_or(|s| s.cursor != screen.cursor)
                {
                    self.cursor_on = true;
                    self.blink = None;
                }
                if self.screen.as_ref().and_then(|s| s.selection) != screen.selection {
                    let weak = cx.weak_entity();
                    cx.defer(move |cx| {
                        let _ = weak.update_in(cx, |pane, window, _| {
                            window.notify_text_selection_changed(&pane.handle);
                        });
                    });
                }
                self.screen = Some(screen);
            }
            Update::Copy(target, text) => clipboard::write(target, text, cx),
            Update::Clipboard(target, text) => {
                self.defer_clipboard(cx, move |pane, window, cx| {
                    pane.write_from_terminal(target, text, window, cx);
                });
            }
            Update::ClipboardRead(request) => {
                self.defer_clipboard(cx, move |pane, window, cx| {
                    pane.request_clipboard(request, window, cx);
                });
            }
            Update::Bell => self.bell = true,
            Update::PasteInterrupted => self.paste_interrupted = true,
            Update::Event(event) => {
                if let TerminalEvent::Exited(code) = event {
                    self.clear_drop_target();
                    self.clipboard_prompt = None;
                    self.reset_interaction();
                    self.exited = true;
                    self.status = Some(format!("Process exited with code {code}"));
                }
                cx.emit(event);
            }
            Update::Changed(change) => {
                self.detach();
                self.exited = true;
                if self.session.owned() {
                    self.status = Some(change.to_string());
                    self.recovery = Some(Recovery::Changed(change));
                } else {
                    self.status = Some("This harness terminal is no longer available.".into());
                }
            }
            Update::Status(status) => {
                self.keyboard.reset_bindings();
                self.clipboard_prompt = None;
                self.status = status;
            }
        }
        cx.notify();
    }
}
