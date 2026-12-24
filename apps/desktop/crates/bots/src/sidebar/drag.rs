use super::BotSidebar;
use gpui::{Context, Div, EntityId, Render, Stateful, Window, div, prelude::*, px};
use gpui_component::ActiveTheme;
use uuid::Uuid;

#[derive(Clone, PartialEq)]
pub(super) enum Item {
    Bot(String),
    Section(Uuid),
}

#[derive(Clone)]
struct Drag {
    owner: EntityId,
    generation: std::rc::Weak<()>,
    item: Item,
    title: String,
}

impl Render for Drag {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .rounded(px(8.))
            .p(px(10.))
            .bg(cx.theme().background)
            .shadow_md()
            .child(self.title.clone())
    }
}

impl BotSidebar {
    pub(super) fn draggable(
        &self,
        row: Stateful<Div>,
        item: Item,
        title: String,
        index: usize,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        if !self.can_edit_sections() {
            return row;
        }
        let owner = cx.entity_id();
        let target = item.clone();
        let generation = std::rc::Rc::downgrade(&self.generation);
        row.on_drag(
            Drag {
                owner,
                generation: generation.clone(),
                item: item.clone(),
                title,
            },
            |drag, _, _, cx| cx.new(|_| drag.clone()),
        )
        .drag_over::<Drag>(move |s, d, _, cx| {
            if d.owner == owner && d.generation.upgrade().is_some() && d.item != target {
                s.bg(cx.theme().primary.opacity(0.16))
            } else {
                s
            }
        })
        .on_drop(cx.listener(move |sidebar, drag: &Drag, window, cx| {
            if generation.upgrade().is_none()
                || drag.generation.upgrade().is_none()
                || owner != drag.owner
                || drag.item == item
                || !sidebar.can_edit_sections()
            {
                return;
            }
            let Some(&row) = sidebar.rows.get(index) else {
                return;
            };
            let same_target = match &item {
                Item::Bot(id) => sidebar.roster.bot(row).is_some_and(|bot| bot.matches(id)),
                Item::Section(id) => row == super::roster::Row::Section(*id),
            };
            if !same_target {
                return;
            }
            let Some(bounds) = sidebar.list.bounds_for_item(index) else {
                return;
            };
            let y = window.mouse_position().y;
            match &drag.item {
                Item::Bot(id) => {
                    let placement =
                        sidebar
                            .roster
                            .placement(&sidebar.rows, id, index, y > bounds.center().y);
                    sidebar.place(Some(id), placement, cx);
                }
                Item::Section(id) => {
                    let dest =
                        sidebar
                            .roster
                            .section_index(&sidebar.rows, *id, index, |first, last| {
                                let top =
                                    sidebar.list.bounds_for_item(first).unwrap_or(bounds).top();
                                let bottom = sidebar
                                    .list
                                    .bounds_for_item(last)
                                    .unwrap_or(bounds)
                                    .bottom();
                                y > (top + bottom) / 2.
                            });
                    if let Some(i) = dest {
                        sidebar.change_sections(None, sidebar.roster.sections.reorder(*id, i), cx);
                    }
                }
            }
        }))
    }
}
