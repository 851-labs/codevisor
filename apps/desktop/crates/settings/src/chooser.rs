use super::*;
use desktop_ui::choices::{Item, Labels, Pick, Picker, PickerTrigger};
use gpui::Anchor;
use gpui_component::{button::Button, popover::Popover};

pub(super) trait Source {
    fn items(&self) -> Vec<(String, Item)>;
    fn select(&self, page: &Page, id: &str) -> Option<Action>;
}

impl SettingsPane {
    fn open_choices(&mut self, labels: Labels, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy() || self.loading.is_some() || self.chooser.is_some() {
            return;
        }
        let Some(source) = self.screen.as_ref().and_then(|screen| screen.choices()) else {
            return;
        };
        let (ids, rows): (Vec<_>, Vec<_>) = source.items().into_iter().unzip();
        let page = self.history.current.clone();
        let picker = cx.new(|cx| Picker::new(rows, labels, window, cx));
        cx.subscribe(&picker, move |pane, sender, event, cx| {
            if pane.chooser.as_ref() != Some(&sender)
                || pane.history.current != page
                || pane.busy()
                || pane.loading.is_some()
            {
                return;
            }
            match event {
                Pick::Cancel => pane.close_choices(),
                Pick::Selected(index) => {
                    let Some(action) = pane
                        .screen
                        .as_ref()
                        .and_then(|screen| screen.choices())
                        .and_then(|source| source.select(&page, ids.get(*index)?))
                    else {
                        return;
                    };
                    pane.chooser = None;
                    action.invoke(pane, cx);
                }
            }
            cx.notify();
        })
        .detach();
        window.focus(&picker.focus_handle(cx), cx);
        self.chooser = Some(picker);
    }

    fn close_choices(&mut self) {
        self.chooser = None;
        self.focus_pending = true;
        if let Page::HarnessAccounts(page) = &mut self.history.current {
            page.adding_provider = false;
            self.scroll = gpui::ScrollHandle::new();
        }
    }

    pub(super) fn mount_provider_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(&self.history.current, Page::HarnessAccounts(page) if page.adding_provider) {
            self.open_choices(
                Labels {
                    prompt: "Search providers",
                    search: "Search providers",
                    empty: "No matching providers",
                },
                window,
                cx,
            );
        }
    }

    fn toggle_harnesses(&mut self, open: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !matches!(self.history.current, Page::Tab(SettingsTab::Harnesses)) {
            return;
        }
        if open {
            self.open_choices(
                Labels {
                    prompt: "Search harnesses",
                    search: "Search harnesses",
                    empty: "No matching harnesses",
                },
                window,
                cx,
            );
        } else if self.chooser.is_some() {
            self.close_choices();
        }
        cx.notify();
    }
}

pub(super) fn add_harness(ui: &Ui, available: bool) -> Popover {
    let picker = ui.pane.chooser.as_ref();
    let open = picker.is_some();
    let disabled = !available || ui.busy();
    let button = Button::new("add-harness")
        .small()
        .compact()
        .label("Add Harness")
        .accessibility_label("Add Harness")
        .dropdown_caret(true);
    let trigger = PickerTrigger::new(
        button,
        "Add Harness",
        disabled,
        ui.cx.listener(|pane, _, window, cx| {
            pane.toggle_harnesses(pane.chooser.is_none(), window, cx)
        }),
    );
    Popover::new("add-harness-menu")
        .anchor(Anchor::TopRight)
        .trigger(trigger)
        .open(open)
        .on_open_change(ui.cx.listener(move |pane, open, window, cx| {
            if !disabled {
                pane.toggle_harnesses(*open, window, cx);
            }
        }))
        .when_some(picker, |popup, picker| {
            popup
                .w(px(298.))
                .h(px(302.))
                .p_0()
                .track_focus(&picker.focus_handle(ui.cx))
                .child(picker.clone())
        })
}
