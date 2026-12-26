use super::{Choice, LaunchEvent, Launcher, Menu};
use crate::launch::machine_picker::{self, Event, MachinePicker};
use gpui::{Anchor, Context, Entity, Focusable, StyleRefinement, Window, prelude::*, px};
use gpui_component::popover::Popover;

impl Launcher {
    fn machine_choice(&self) -> Choice {
        match &self.draft.sandbox {
            Some(plan) => Choice::Sandbox(plan.choice.profile.clone()),
            None => Choice::Machine(self.draft.machine.clone()),
        }
    }

    pub(in crate::launch) fn machine_control(&self, cx: &Context<Self>) -> Option<Popover> {
        let picker = if let Some(Menu::Machine(picker)) = &self.menu {
            Some(picker)
        } else {
            None
        };
        if picker.is_none()
            && !self.fleet.visible()
            && self.draft.sandbox.is_none()
            && self.draft.destination.is_none()
        {
            return None;
        }
        let busy = self.fleet.switching() || self.fleet.waiting.is_some() || self.sandbox.busy();
        let trigger = machine_picker::trigger(
            &self.machine_choice(),
            &self.fleet.catalog,
            busy,
            !self.can_open_machines(),
            cx,
            cx.listener(|this, _, window, cx| {
                if matches!(this.menu, Some(Menu::Machine(_))) {
                    this.dismiss(window, cx);
                } else {
                    this.open_machines(window, cx);
                }
            }),
        );
        Some(
            Popover::new("machine-picker")
                .anchor(Anchor::BottomCenter)
                .arrow(true)
                .p_0()
                .rounded(px(14.))
                .w(px(336.))
                .h(px(picker.map_or(400., |view| view.read(cx).height())))
                .trigger_style(StyleRefinement::default().mx(px(-5.)).my(px(-3.)).min_w_0())
                .trigger(trigger)
                .open(picker.is_some())
                .when_some(picker, |popup, picker| {
                    popup
                        .track_focus(&picker.focus_handle(cx))
                        .child(picker.clone())
                })
                .on_open_change(cx.listener(|this, open, window, cx| {
                    if *open {
                        this.open_machines(window, cx);
                    } else if matches!(this.menu, Some(Menu::Machine(_))) {
                        this.close_picker(cx);
                    }
                })),
        )
    }

    fn can_open_machines(&self) -> bool {
        self.draft.target.pane().is_none()
            && !self.readonly()
            && (!self.draft.identity.configuration_bound() || !self.routed())
    }

    fn open_machines(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_open_machines() {
            return;
        }
        self.dismiss_commands(cx);
        let picker = cx.new(|cx| {
            MachinePicker::new(
                self.machine_choice(),
                self.fleet.catalog.clone(),
                true,
                window,
                cx,
            )
        });
        cx.subscribe_in(&picker, window, Self::machine_event)
            .detach();
        self.menu = Some(Menu::Machine(picker));
        self.refresh_machines(cx);
        cx.notify();
    }

    pub(super) fn refresh_machine_picker(&self, cx: &mut Context<Self>) {
        if let Some(Menu::Machine(picker)) = &self.menu {
            picker.update(cx, |picker, cx| {
                picker.refresh(self.fleet.catalog.clone(), self.fleet.loading.is_some(), cx)
            });
        }
    }

    fn machine_event(
        &mut self,
        sender: &Entity<MachinePicker>,
        event: &Event,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !matches!(&self.menu,Some(Menu::Machine(active)) if active == sender) {
            return;
        }
        if matches!(event, Event::Refresh) {
            self.refresh_machines(cx);
            return;
        }
        self.dismiss(w, cx);
        match event {
            Event::Choose(Choice::Machine(id)) => self.choose_machine(id.clone(), cx),
            Event::Choose(Choice::Sandbox(id)) => self.select_sandbox(id, cx),
            Event::ManageMachines | Event::ManageSandboxes => cx.emit(LaunchEvent::Machines {
                sandboxes: matches!(event, Event::ManageSandboxes),
            }),
            Event::Dismiss | Event::Refresh => {}
        }
    }
}
