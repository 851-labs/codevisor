use crate::{row, system_icon};
use desktop_core::sections::Section;
use gpui::{Div, FontWeight, ParentElement, Pixels, Styled, Window, px};
use gpui_component::{
    ActiveTheme, Icon, Side,
    menu::{PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use uuid::Uuid;

#[cfg(test)]
mod tests;

pub const MOVE_TO_SECTION: &str = "Move to Section";

#[derive(Debug, PartialEq, Eq)]
pub enum SectionEntry<'a> {
    Choice {
        label: &'a str,
        target: Option<Uuid>,
        checked: bool,
    },
    Divider,
    Create,
}

pub fn section_entries(sections: &[Section], current: Option<Uuid>) -> Vec<SectionEntry<'_>> {
    let choice = |label, target| SectionEntry::Choice {
        label,
        target,
        checked: current == target,
    };
    let mut entries = vec![choice("No Section", None)];
    if !sections.is_empty() {
        entries.push(SectionEntry::Divider);
        for section in sections {
            entries.push(choice(&section.name, Some(section.id)));
        }
    }
    entries.extend([SectionEntry::Divider, SectionEntry::Create]);
    entries
}

#[derive(Clone, Copy)]
pub enum SectionMove {
    Up,
    Down,
}

impl SectionMove {
    pub fn target(self, sections: &[Section], id: Uuid) -> Option<usize> {
        let index = sections.iter().position(|section| section.id == id)?;
        match self {
            Self::Up => index.checked_sub(1),
            Self::Down => (index + 1 < sections.len()).then_some(index + 1),
        }
    }
}

pub fn content_width(width: f32) -> Pixels {
    let border = px(1.);
    px(width) - border * 2.
}

#[derive(Clone, Copy)]
enum Above {
    Top,
    Divider,
    Row,
}

fn menu_row(window: &Window, above: Above, last: bool) -> Div {
    row()
        .mt(match above {
            Above::Top => px(2.),
            Above::Divider => px(1.),
            Above::Row => px(0.),
        })
        .mb(if last { px(2.) } else { px(0.) })
        .h(px(24.) - window.rem_size() * 0.125)
        .gap(px(5.))
        .text_size(px(13.))
        .font_weight(FontWeight::NORMAL)
}

impl Edit {
    fn appearance(self) -> (&'static str, &'static str, IconName) {
        match self {
            Self::Rename => ("Rename Section…", "pencil", IconName::Pencil),
            Self::Move(SectionMove::Up) => ("Move Up", "arrow.up", IconName::ArrowUp),
            Self::Move(SectionMove::Down) => ("Move Down", "arrow.down", IconName::ArrowDown),
            Self::Delete => ("Delete Section", "trash", IconName::Trash),
        }
    }

    fn symbol(self) -> &'static str {
        self.appearance().1
    }

    fn item(self) -> PopupMenuItem {
        let (label, symbol, icon) = self.appearance();
        PopupMenuItem::element(move |window, cx| {
            let above = match self {
                Self::Rename => Above::Top,
                Self::Move(_) => Above::Row,
                Self::Delete => Above::Divider,
            };
            let last = matches!(self, Self::Move(SectionMove::Down) | Self::Delete);
            let row = menu_row(window, above, last)
                .child(system_icon(symbol, icon, 16).points(13))
                .child(label);
            if matches!(self, Self::Delete) {
                row.text_color(cx.theme().danger)
            } else {
                row
            }
        })
        .accessibility_label(label)
    }
}

pub fn option_icon(name: IconName) -> Icon {
    Icon::new(name).size(px(14.)).my(px(5.)).mr(px(2.))
}

pub fn create() -> PopupMenuItem {
    let label = "New Section…";
    PopupMenuItem::element(move |window, _| menu_row(window, Above::Divider, true).child(label))
        .accessibility_label(label)
        .icon(option_icon(IconName::FolderPlus))
}

pub fn destinations(
    menu: PopupMenu,
    sections: &[Section],
    current: Option<Uuid>,
    bind: impl Fn(PopupMenuItem, Option<Uuid>) -> PopupMenuItem,
    create: PopupMenuItem,
) -> PopupMenu {
    let mut menu = menu
        .min_w(content_width(159.))
        .accessibility_label(MOVE_TO_SECTION)
        .check_side(Side::Left);
    for entry in section_entries(sections, current) {
        menu = match entry {
            SectionEntry::Choice {
                label,
                target,
                checked,
            } => {
                let name = label.to_owned();
                let above = if target.is_none() {
                    Above::Top
                } else if target == sections.first().map(|s| s.id) {
                    Above::Divider
                } else {
                    Above::Row
                };
                let last = target.is_none() || target == sections.last().map(|s| s.id);
                let item = PopupMenuItem::element(move |window, _| {
                    menu_row(window, above, last)
                        .min_w(px(0.))
                        .truncate()
                        .child(name.clone())
                })
                .accessibility_label(label.to_owned())
                .checked(checked);
                menu.item(bind(item, target))
            }
            SectionEntry::Divider => menu.separator(),
            SectionEntry::Create => return menu.item(create),
        };
    }
    menu
}

#[derive(Clone, Copy)]
pub enum Edit {
    Rename,
    Move(SectionMove),
    Delete,
}

pub fn management(
    menu: PopupMenu,
    sections: &[Section],
    section: &Section,
    bind: impl Fn(PopupMenuItem, Edit) -> PopupMenuItem,
) -> PopupMenu {
    menu_items(sections, section, bind).into_iter().fold(
        menu.min_w(content_width(160.))
            .accessibility_label(section.name.clone()),
        |menu, (_, item)| menu.item(item),
    )
}

pub fn menu_items(
    sections: &[Section],
    section: &Section,
    bind: impl Fn(PopupMenuItem, Edit) -> PopupMenuItem,
) -> [(&'static str, PopupMenuItem); 5] {
    let movement = |direction: SectionMove| {
        let action = Edit::Move(direction);
        let item = action.item();
        let item = if direction.target(sections, section.id).is_none() {
            item.disabled(true)
        } else {
            bind(item, action)
        };
        (action.symbol(), item)
    };
    let choice = |action: Edit| (action.symbol(), bind(action.item(), action));
    [
        choice(Edit::Rename),
        movement(SectionMove::Up),
        movement(SectionMove::Down),
        ("", PopupMenuItem::separator()),
        choice(Edit::Delete),
    ]
}
