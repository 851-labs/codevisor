use super::{Control, Launcher, Menu};
use desktop_ui::{icon, row};
use gpui::{
    AccessibleAction, Anchor, App, Context, Div, Focusable, Interactivity, SharedString,
    StyleRefinement, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    popover::Popover,
};
use gpui_kit_assets::IconName;

#[derive(IntoElement)]
struct PickerChip(Button);

impl InteractiveElement for PickerChip {
    fn interactivity(&mut self) -> &mut Interactivity {
        self.0.interactivity()
    }
}

impl StatefulInteractiveElement for PickerChip {}

impl Selectable for PickerChip {
    fn selected(self, open: bool) -> Self {
        Self(self.0.open(open).aria_expanded(open))
    }

    fn is_selected(&self) -> bool {
        self.0.is_open()
    }
}

impl RenderOnce for PickerChip {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        self.0
    }
}

impl Launcher {
    pub(super) fn run_controls(&self, cx: &Context<Self>) -> Div {
        row()
            .min_w_0()
            .gap(px(4.))
            .px(px(6.))
            .py(px(4.))
            .rounded_full()
            .border_1()
            .border_color(cx.theme().border)
            .shadow_sm()
            .bg(cx.theme().background.opacity(0.58))
            .child(self.run_picker(Control::Project, cx))
            .when(self.draft.target.location().is_some(), |group| {
                group
                    .child(
                        div()
                            .flex_none()
                            .w(px(1.))
                            .h(px(14.))
                            .bg(cx.theme().border)
                            .when(self.hovered.is_some(), |divider| divider.opacity(0.)),
                    )
                    .child(self.run_picker(Control::Location, cx))
            })
    }

    fn run_picker(&self, control: Control, cx: &Context<Self>) -> Popover {
        let picker = match &self.menu {
            Some(Menu::Picker(active, picker)) if *active == control => Some(picker),
            _ => None,
        };
        let (id, width, height) = match control {
            Control::Project => ("project-picker", 280., 292.),
            Control::Location => ("location-picker", 220., 132.),
        };
        let bounds = StyleRefinement::default().mx(px(-5.)).my(px(-3.)).min_w_0();
        Popover::new(id)
            .anchor(Anchor::BottomCenter)
            .arrow(true)
            .p_0()
            .rounded(px(14.))
            .w(px(width))
            .h(px(height))
            .trigger_style(bounds)
            .trigger(self.trigger(control, cx))
            .open(picker.is_some())
            .when_some(picker, |popup, picker| {
                popup
                    .track_focus(&picker.focus_handle(cx))
                    .child(picker.clone())
            })
            .on_open_change(cx.listener(move |this, open, window, cx| {
                if *open {
                    this.open_picker(control, window, cx);
                } else if matches!(this.menu, Some(Menu::Picker(active, _)) if active == control) {
                    this.close_picker(cx);
                }
            }))
    }

    fn trigger(&self, control: Control, cx: &Context<Self>) -> PickerChip {
        let (id, label, help) = match control {
            Control::Project => (
                "project",
                "Project",
                "Choose which project this chat works in",
            ),
            Control::Location => ("location", "Run location", "Where this chat's commands run"),
        };
        let (image, text) = match (control, self.draft.target.selection()) {
            (Control::Project, None) => (IconName::Folders, "No project"),
            (Control::Project, Some(project)) => (IconName::Folder, project.name.as_str()),
            (Control::Location, Some(project)) if project.new_worktree => {
                (IconName::GitBranchPlus, "New worktree")
            }
            (Control::Location, _) => (IconName::Folder, "Project directory"),
        };
        let value: SharedString = text.to_owned().into();
        let hover = cx.theme().foreground.opacity(0.06);
        let button = Button::new(id)
            .custom(ButtonCustomVariant::new(cx).hover(hover).active(hover))
            .small()
            .h(px(26.))
            .px(px(6.))
            .min_w_0()
            .max_w_full()
            .rounded(px(13.))
            .active(|button| button.opacity(0.8))
            .accessibility_id(id)
            .accessibility_label(label)
            .tooltip(help)
            .disabled(self.sending.is_some())
            .on_hover(cx.listener(move |this, inside, _, cx| {
                if *inside {
                    this.hovered = Some(control);
                } else if this.hovered == Some(control) {
                    this.hovered = None;
                }
                cx.notify();
            }))
            .child(
                row()
                    .min_w_0()
                    .gap(px(5.))
                    .text_size(px(12.))
                    .child(icon(image, 12.).text_color(cx.theme().muted_foreground))
                    .child(div().min_w_0().truncate().child(value.clone())),
            );
        PickerChip(button)
            .aria_value(value)
            .when(self.sending.is_none(), |chip| {
                let toggle = cx.listener(move |this, _: &(), window, cx| {
                    if matches!(this.menu, Some(Menu::Picker(active, _)) if active == control) {
                        this.dismiss(window, cx);
                    } else {
                        this.open_picker(control, window, cx);
                    }
                });
                chip.on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
                    toggle(&(), window, cx)
                })
            })
    }
}
