use super::{
    Editor, Operation, Result,
    delivery::{Guest, Outcome, Plan, Prepared, Reservation},
};
use crate::{BotEvent, conversation::Bot};
use desktop_ui::run;
use gpui::{App, Context, DismissEvent, Task};
use tokio::sync::watch;

pub(in crate::editor) enum Phase {
    Starting {
        reservation: Reservation,
        _task: Task<()>,
        _progress: Task<()>,
        status: String,
    },
    Cleaning,
    Writing,
    Checking,
    Linking,
    Pending(Box<Pending>),
}

pub(in crate::editor) struct Pending {
    reservation: Reservation,
    guest: Guest,
    bot: Option<Bot>,
}

impl Phase {
    pub(in crate::editor) fn notice(&self) -> Option<&str> {
        match self {
            Self::Starting { status, .. } => Some(status),
            Self::Cleaning => Some("Cleaning up the sandbox…"),
            Self::Writing => Some("Setting up the bot in the sandbox…"),
            Self::Checking => Some("Checking for the bot in the sandbox…"),
            Self::Linking => Some("Linking the bot’s workspace…"),
            Self::Pending(_) => None,
        }
    }
}

impl Editor {
    pub(in crate::editor) fn sandbox_pending(&self) -> bool {
        matches!(self.operation, Some(Operation::Sandbox(Phase::Pending(_))))
    }

    pub(in crate::editor) fn sandbox_starting(&self) -> bool {
        matches!(
            self.operation,
            Some(Operation::Sandbox(Phase::Starting { .. }))
        )
    }

    pub(in crate::editor) fn submit_sandbox(&mut self, cx: &mut Context<Self>) {
        self.error = None;
        if self.sandbox_pending() {
            if let Some(Operation::Sandbox(Phase::Pending(pending))) = self.operation.take() {
                self.resume_sandbox(*pending, cx);
            }
        } else if let Err(error) = self.start_sandbox(cx) {
            self.fail(error);
        }
        cx.notify();
    }

    fn start_sandbox(&mut self, cx: &mut Context<Self>) -> Result<()> {
        let plan = Plan::new(self, cx)?;
        let status = plan.status();
        let reservation = plan.reserve(self)?;
        let (updates, mut messages) = watch::channel(status.clone());
        let progress = cx.spawn(async move |weak, cx| {
            while messages.changed().await.is_ok() {
                let message = messages.borrow_and_update().clone();
                let _ = weak.update(cx, |editor, cx| {
                    if let Some(Operation::Sandbox(Phase::Starting { status, .. })) =
                        &mut editor.operation
                    {
                        *status = message;
                        cx.notify();
                    }
                });
            }
        });
        let task = run(
            cx,
            plan.prepare(reservation.clone(), updates),
            |editor, result, cx| {
                let Some(reservation) = editor.take_startup() else {
                    return;
                };
                match result {
                    Ok(prepared) => editor.write_sandbox(prepared, reservation, cx),
                    Err(error) => editor.cleanup(reservation, Some(error), cx),
                }
            },
        );
        self.operation = Some(Operation::Sandbox(Phase::Starting {
            reservation,
            _task: task,
            _progress: progress,
            status,
        }));
        Ok(())
    }

    fn take_startup(&mut self) -> Option<Reservation> {
        if !self.sandbox_starting() {
            return None;
        }
        match self.operation.take() {
            Some(Operation::Sandbox(Phase::Starting { reservation, .. })) => Some(reservation),
            _ => None,
        }
    }

    pub(in crate::editor) fn release_sandbox(&mut self, cx: &mut App) {
        if let Some(reservation) = self.take_startup() {
            cx.spawn(async move |_| {
                let _ = desktop_core::background(reservation.cancel()).await;
            })
            .detach();
        }
    }

    pub(in crate::editor) fn cancel_sandbox(&mut self, cx: &mut Context<Self>) {
        if let Some(reservation) = self.take_startup() {
            self.cleanup(reservation, None, cx);
        } else if self.operation.is_none() || self.sandbox_pending() {
            cx.emit(DismissEvent);
        }
    }

    fn cleanup(
        &mut self,
        reservation: Reservation,
        error: Option<anyhow::Error>,
        cx: &mut Context<Self>,
    ) {
        self.operation = Some(Operation::Sandbox(Phase::Cleaning));
        run(cx, reservation.cancel(), move |editor, result, cx| {
            editor.operation = None;
            match (error, result) {
                (None, Ok(())) => cx.emit(DismissEvent),
                (Some(error), Ok(())) => editor.fail(error),
                (reason, Err(_)) => {
                    let reason = reason.map(|err| format!("{err} ")).unwrap_or_default();
                    editor.error = Some(format!(
                        "{reason}Couldn’t confirm cleanup. Review the machine in Sandboxes."
                    ));
                }
            }
        })
        .detach();
        cx.notify();
    }

    fn write_sandbox(
        &mut self,
        prepared: Prepared,
        reservation: Reservation,
        cx: &mut Context<Self>,
    ) {
        let mut pending = Pending {
            reservation,
            guest: prepared.guest.clone(),
            bot: None,
        };
        self.operation = Some(Operation::Sandbox(Phase::Writing));
        run(
            cx,
            async move { Ok(prepared.send().await) },
            move |editor, result, cx| match result.unwrap_or(Outcome::Unknown) {
                Outcome::Created(bot) => {
                    pending.bot = Some(bot);
                    editor.resume_sandbox(pending, cx);
                }
                Outcome::Rejected(error) => editor.cleanup(pending.reservation, Some(error), cx),
                Outcome::Recovered(bot) => {
                    pending.bot = Some(bot);
                    editor.pending_sandbox(
                        pending,
                        "The bot exists, but setup wasn’t confirmed. Retry to link its workspace.",
                    );
                }
                Outcome::Unknown => editor.unknown_sandbox(pending),
            },
        )
        .detach();
    }

    fn resume_sandbox(&mut self, pending: Pending, cx: &mut Context<Self>) {
        let Some(bot) = &pending.bot else {
            self.check_sandbox(pending, cx);
            return;
        };
        let claim = pending.reservation.claim(bot.workspace_id.clone());
        self.operation = Some(Operation::Sandbox(Phase::Linking));
        run(cx, claim, move |editor, result, cx| {
            if let Err(error) = result {
                editor.pending_sandbox(
                    pending,
                    &format!("The bot was created. Retry to link its workspace. {error}"),
                );
                return;
            }
            let route = pending.guest.route;
            if route.check().is_ok()
                && let Some(bot) = pending.bot
            {
                cx.emit(BotEvent::Changed(route.client().connection_id()));
                cx.emit(BotEvent::OpenMachineSession {
                    machine_id: route.id().to_owned(),
                    connection: route.client().connection_id(),
                    session_id: bot.session_id,
                });
            }
            cx.emit(DismissEvent);
        })
        .detach();
    }

    fn check_sandbox(&mut self, mut pending: Pending, cx: &mut Context<Self>) {
        self.operation = Some(Operation::Sandbox(Phase::Checking));
        let guest = pending.guest.clone();
        run(
            cx,
            async move { guest.find().await },
            move |editor, result, cx| {
                if let Ok(Some(bot)) = result {
                    pending.bot = Some(bot);
                    editor.resume_sandbox(pending, cx);
                } else {
                    editor.unknown_sandbox(pending);
                }
            },
        )
        .detach();
    }

    fn unknown_sandbox(&mut self, pending: Pending) {
        self.pending_sandbox(pending, "Couldn’t confirm whether the bot was created. The sandbox was kept. Retry checks for the same bot without creating another.");
    }

    fn pending_sandbox(&mut self, pending: Pending, message: &str) {
        self.operation = Some(Operation::Sandbox(Phase::Pending(Box::new(pending))));
        self.error = Some(message.to_owned());
    }
}
