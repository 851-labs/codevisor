use super::{Control, Launcher, Menu};
use desktop_chat::model_picker::PickerTrigger;
use desktop_ui::{material, row, system_icon};
use gpui::{
    Anchor, App, Context, Div, Focusable, Role, SharedString, StyleRefinement, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    popover::Popover,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

impl Launcher {
    pub(super) fn run_controls(&self, cx: &Context<Self>) -> Div {
        let tint = |alpha| {
            cx.theme()
                .background
                .blend(cx.theme().foreground.opacity(alpha))
        };
        let group = material::elevated(row(), cx)
            .group("project-choices")
            .min_w_0()
            .gap(px(4.))
            .px(px(6.))
            .py(px(4.))
            .rounded_full()
            .bg(gpui::linear_gradient(
                180.,
                gpui::linear_color_stop(tint(0.027), 0.3),
                gpui::linear_color_stop(tint(0.01), 0.78),
            ))
            .when_some(self.machine_control(cx), |group, picker| {
                group
                    .child(picker)
                    .child(div().flex_none().w(px(1.)).h(px(14.)).bg(cx.theme().border))
            });
        if self.runner_destination() {
            let name = match self.draft.target.selection() {
                Some(project) if self.runner_ready() => project.name.as_str(),
                _ if self.resolving.is_some() => "Loading project…",
                _ => "Sandbox project",
            };
            let value: SharedString = name.to_owned().into();
            return group.child(
                run_label(IconName::Folder, value.clone(), cx)
                    .id("managed-project")
                    .role(Role::Label)
                    .aria_label(format!("Project, {name}"))
                    .h(px(26.))
                    .px(px(8.))
                    .tooltip(move |w, cx| Tooltip::new(value.clone()).build(w, cx)),
            );
        }
        group.child(self.run_picker(Control::Project, cx)).when(
            self.draft.sandbox.is_none()
                && (self.draft.target.location().is_some()
                    || self
                        .draft
                        .target
                        .missing()
                        .is_some_and(|m| !m.repo_key.is_empty())),
            |group| {
                group
                    .child(
                        div()
                            .flex_none()
                            .w(px(1.))
                            .h(px(14.))
                            .bg(cx.theme().border)
                            .group_hover("project-choices", |divider| divider.opacity(0.)),
                    )
                    .child(self.run_picker(Control::Location, cx))
            },
        )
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

    fn trigger(&self, control: Control, cx: &Context<Self>) -> PickerTrigger {
        let (id, label, help) = match control {
            Control::Project => (
                "project",
                "Project",
                "Choose which project this chat works in",
            ),
            Control::Location => ("location", "Run location", "Where this chat's commands run"),
        };
        let (image, text) = match (control, self.draft.target.selection()) {
            (Control::Project, None) => (IconName::Folder, "No project"),
            (Control::Project, Some(project)) => (IconName::Folder, project.name.as_str()),
            (Control::Location, Some(project)) if project.new_worktree => {
                (IconName::GitBranchPlus, "New worktree")
            }
            (Control::Location, _) => (IconName::Folder, "Project directory"),
        };
        let text = match (control, self.draft.target.missing()) {
            (Control::Project, Some(missing)) => missing.name.as_str(),
            (Control::Location, Some(missing)) if missing.new_worktree => "New worktree",
            _ => text,
        };
        let value: SharedString = text.to_owned().into();
        let hover = cx.theme().foreground.opacity(0.06);
        let button = Button::new(id)
            .custom(ButtonCustomVariant::new(cx).hover(hover).active(hover))
            .small()
            .h(px(26.))
            .pl(px(7.))
            .pr(px(6.))
            .min_w_0()
            .max_w_full()
            .rounded(px(13.))
            .active(|button| button.opacity(0.8))
            .accessibility_id(id)
            .accessibility_label(label)
            .tooltip(help)
            .child(run_label(image, value.clone(), cx));
        PickerTrigger::new(
            button,
            value,
            self.configuration_locked() || !self.routed(),
            cx.listener(move |this, _, window, cx| {
                if matches!(this.menu, Some(Menu::Picker(active, _)) if active == control) {
                    this.dismiss(window, cx);
                } else {
                    this.open_picker(control, window, cx);
                }
            }),
        )
    }
}

fn run_label(image: IconName, value: SharedString, cx: &App) -> Div {
    let name = match image {
        IconName::GitBranchPlus => "arrow.triangle.branch",
        _ => "folder",
    };
    material::control(cx)
        .gap(px(6.))
        .child(
            row()
                .w(px(14.))
                .flex_none()
                .justify_center()
                .pb(px(2.))
                .child(
                    system_icon(name, image, 16)
                        .points(12)
                        .color(material::secondary(cx)),
                ),
        )
        .child(div().min_w_0().truncate().child(value))
}
