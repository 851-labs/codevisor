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
        let owner = cx.entity_id();
        let target = item.clone();
        row.on_drag(
            Drag {
                owner,
                item: item.clone(),
                title,
            },
            |drag, _, _, cx| cx.new(|_| drag.clone()),
        )
        .drag_over::<Drag>(move |s, d, _, cx| {
            if d.owner == owner && d.item != target {
                s.bg(cx.theme().primary.opacity(0.16))
            } else {
                s
            }
        })
        .on_drop(cx.listener(move |sidebar, drag: &Drag, window, cx| {
            if owner != drag.owner || drag.item == item || sidebar.writing {
                return;
            }
            let after = sidebar
                .list
                .bounds_for_item(index)
                .is_some_and(|b| window.mouse_position().y > b.center().y);
            let sections = &sidebar.roster.sections;
            match (&drag.item, &item) {
                (Item::Bot(id), Item::Bot(anchor)) => {
                    sidebar.place(sidebar.roster.placement(id, anchor, after), cx)
                }
                (Item::Bot(id), Item::Section(section)) => {
                    sidebar.change_sections(Ok(sections.move_bot(id, Some(*section))), cx)
                }
                (Item::Section(id), target) => {
                    let section = match target {
                        Item::Section(s) => Some(*s),
                        Item::Bot(bot) => sections.membership(bot),
                    };
                    let dest = sections
                        .items
                        .iter()
                        .filter(|s| s.id != *id)
                        .position(|s| Some(s.id) == section);
                    if let Some(i) = dest {
                        sidebar.change_sections(
                            sections.reorder(
                                *id,
                                i + usize::from(after || matches!(target, Item::Bot(_))),
                            ),
                            cx,
                        );
                    }
                }
            }
        }))
    }
}
