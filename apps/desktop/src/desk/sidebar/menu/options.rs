use super::{super::groups::Id, Menu};
use crate::profile::{Grouping, RowDetail, ServerState};
use desktop_ui::{row, system_icon};
use gpui::{AnyElement, IntoElement, ParentElement, Styled, px};
use gpui_component::{
    Icon, Side,
    menu::{PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;

pub(super) struct Submenu {
    pub(super) label: &'static str,
    pub(super) icon: IconName,
    #[cfg(target_os = "macos")]
    pub(super) symbol: &'static str,
    choices: Vec<Choice>,
}

#[derive(Clone, Copy)]
struct Choice {
    change: Change,
    checked: bool,
}

#[derive(Clone, Copy)]
enum Change {
    GroupBy(Grouping),
    Toggle(RowDetail),
}

pub(super) fn submenus(selected: Grouping, state: &ServerState) -> [Submenu; 2] {
    let grouping = [Grouping::Flat, Grouping::Project, Grouping::Machine];
    [
        Submenu {
            label: "Grouping",
            icon: IconName::LayoutPanelLeft,
            #[cfg(target_os = "macos")]
            symbol: "rectangle.3.group",
            choices: grouping
                .into_iter()
                .map(|option| Choice {
                    change: Change::GroupBy(option),
                    checked: selected == option,
                })
                .collect(),
        },
        Submenu {
            label: "Properties",
            icon: IconName::List,
            #[cfg(target_os = "macos")]
            symbol: "list.bullet",
            choices: RowDetail::ALL
                .into_iter()
                .map(|detail| Choice {
                    change: Change::Toggle(detail),
                    checked: state.row_details.contains(&detail),
                })
                .collect(),
        },
    ]
}

impl Submenu {
    pub(super) fn populate(&self, menu: PopupMenu, owner: &Menu) -> PopupMenu {
        let menu = menu
            .min_w(px(118.))
            .accessibility_label(self.label)
            .check_side(Side::Left);
        self.items(owner)
            .into_iter()
            .fold(menu, |menu, (_, item)| menu.item(item))
    }

    pub(super) fn items(&self, owner: &Menu) -> Vec<(&'static str, PopupMenuItem)> {
        let mut items = Vec::new();
        let none_checked = !self.choices.iter().any(|choice| choice.checked);
        for &Choice { change, checked } in &self.choices {
            if matches!(change, Change::Toggle(RowDetail::Status)) {
                items.push(("", PopupMenuItem::separator()));
            }
            let (label, icon) = change.appearance();
            let item = PopupMenuItem::element(move |_, _| {
                row()
                    .h(px(24.))
                    .gap(px(5.))
                    .text_size(px(13.))
                    .child(change.glyph(icon))
                    .child(label)
            })
            .accessibility_label(label)
            .checked(checked);
            let item = if none_checked {
                item.icon(Icon::empty())
            } else {
                item
            };
            items.push((
                change.symbol(),
                owner.bind(item, move |desk, _, cx| {
                    desk.edit_sidebar(cx, |state| change.apply(state));
                }),
            ));
        }
        items
    }
}

impl Change {
    fn appearance(self) -> (&'static str, IconName) {
        match self {
            Self::GroupBy(Grouping::Flat) => ("None", IconName::SquareSlash),
            Self::GroupBy(Grouping::Project) | Self::Toggle(RowDetail::Project) => {
                ("Project", IconName::Folder)
            }
            Self::GroupBy(Grouping::Machine) | Self::Toggle(RowDetail::Machine) => {
                ("Machine", IconName::Monitor)
            }
            Self::Toggle(RowDetail::PullRequest) => ("PR", IconName::GitPullRequest),
            Self::Toggle(RowDetail::Status) => ("Status", IconName::Zap),
            Self::Toggle(RowDetail::Branch) => ("Branch", IconName::GitBranch),
            Self::Toggle(RowDetail::Handle) => ("Handle", IconName::AtSign),
        }
    }

    fn symbol(self) -> &'static str {
        match self {
            Self::GroupBy(Grouping::Flat) => "rectangle.slash",
            Self::GroupBy(Grouping::Machine) | Self::Toggle(RowDetail::Machine) => {
                "desktopcomputer"
            }
            Self::GroupBy(Grouping::Project) | Self::Toggle(RowDetail::Project) => "folder",
            Self::Toggle(RowDetail::Status) => "bolt.circle",
            Self::Toggle(RowDetail::Handle) => "at",
            Self::Toggle(RowDetail::Branch) => "git-branch",
            Self::Toggle(RowDetail::PullRequest) => "git-pull-request",
        }
    }

    fn glyph(self, fallback: IconName) -> AnyElement {
        if let Self::Toggle(RowDetail::Branch | RowDetail::PullRequest) = self {
            let asset: &'static [u8] = if matches!(self, Self::Toggle(RowDetail::Branch)) {
                include_bytes!(
                    "../../../../../../packages/swift/CodevisorUI/Symbols/git-branch.svg"
                )
            } else {
                include_bytes!(
                    "../../../../../../packages/swift/CodevisorUI/Symbols/git-pull-request.svg"
                )
            };
            return row()
                .size(px(16.))
                .justify_center()
                .child(Icon::default().data(asset).size(px(13.)))
                .into_any_element();
        }
        system_icon(self.symbol(), fallback, 16)
            .points(13)
            .into_any_element()
    }

    fn apply(self, state: &mut ServerState) {
        match self {
            Self::GroupBy(option) => {
                state.grouping = option;
                state.grouping_explicit = true;
                state.collapsed.remove(&Id::List.key());
            }
            Self::Toggle(detail) => {
                if !state.row_details.remove(&detail) {
                    state.row_details.insert(detail);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Submenu {
        fn checked(&self) -> Vec<(&'static str, IconName)> {
            self.choices
                .iter()
                .filter(|choice| choice.checked)
                .map(|choice| choice.change.appearance())
                .collect()
        }

        fn select(&self, label: &str, state: &mut ServerState) {
            let choice = self
                .choices
                .iter()
                .find(|choice| choice.change.appearance().0 == label)
                .unwrap();
            choice.change.apply(state);
        }
    }

    #[test]
    fn grouping_marks_the_effective_choice_and_reopens_only_the_workspace_list() {
        let mut state = ServerState {
            grouping: Grouping::Flat,
            collapsed: ["Workspaces".into(), "Pinned".into()].into(),
            ..Default::default()
        };
        let [grouping, _] = submenus(Grouping::Machine, &state);
        assert_eq!(
            (grouping.label, grouping.icon),
            ("Grouping", IconName::LayoutPanelLeft)
        );
        assert_eq!(grouping.checked(), [("Machine", IconName::Monitor)]);

        grouping.select("Project", &mut state);
        assert!(state.grouping_explicit);
        assert_eq!(state.grouping, Grouping::Project);
        assert_eq!(state.collapsed, ["Pinned".into()].into());
        let [updated, _] = submenus(state.grouping, &state);
        assert_eq!(updated.checked(), [("Project", IconName::Folder)]);
    }

    #[test]
    fn properties_toggle_independently_of_each_other_and_grouping() {
        let mut state = ServerState {
            grouping: Grouping::Machine,
            row_details: [RowDetail::PullRequest, RowDetail::Branch].into(),
            ..Default::default()
        };
        let [_, properties] = submenus(state.grouping, &state);
        assert_eq!(
            (properties.label, properties.icon),
            ("Properties", IconName::List)
        );
        assert_eq!(
            properties.checked(),
            [
                ("PR", IconName::GitPullRequest),
                ("Branch", IconName::GitBranch),
            ]
        );

        properties.select("PR", &mut state);
        properties.select("Project", &mut state);
        assert_eq!(state.grouping, Grouping::Machine);
        assert_eq!(
            state.row_details,
            [RowDetail::Project, RowDetail::Branch].into()
        );
        let [_, updated] = submenus(state.grouping, &state);
        assert_eq!(
            updated.checked(),
            [
                ("Project", IconName::Folder),
                ("Branch", IconName::GitBranch),
            ]
        );
    }
}
