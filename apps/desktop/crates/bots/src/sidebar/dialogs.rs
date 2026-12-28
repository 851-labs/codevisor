use super::BotSidebar;
use crate::{
    conversation::Bot,
    sheet::{self, Sheet},
};
use gpui::{
    App, Context, DismissEvent, Entity, EventEmitter, FocusHandle, Focusable, IntoElement, Render,
    Window, prelude::*,
};
use gpui_component::{
    WindowExt,
    button::ButtonVariant,
    input::{Input, InputState},
};
use uuid::Uuid;

#[derive(Clone)]
pub(super) enum SectionPrompt {
    Create { moving: Option<String> },
    Rename(Uuid),
}

struct SectionName {
    input: Entity<InputState>,
    rename: bool,
}

struct Confirmed(String);

impl EventEmitter<Confirmed> for SectionName {}
impl EventEmitter<DismissEvent> for SectionName {}

impl SectionName {
    fn new(name: Option<&str>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let input = sheet::input(name.unwrap_or_default(), "Name", window, cx);
        if name.is_some() {
            input.update(cx, |field, cx| field.select_all(window, cx));
        }
        Self {
            input,
            rename: name.is_some(),
        }
    }
}

impl Sheet for SectionName {
    const WIDTH: f32 = 340.;

    fn focus(&self, cx: &App) -> Option<FocusHandle> {
        Some(self.input.read(cx).focus_handle(cx))
    }

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        let value = self.input.read(cx).value();
        if !value.trim().is_empty() {
            cx.emit(Confirmed(value.trim().to_owned()));
            cx.emit(DismissEvent);
        }
    }
}

impl Render for SectionName {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (title, label) = if self.rename {
            ("Rename Section", "Rename")
        } else {
            ("New Section", "Create")
        };
        let enabled = !self.input.read(cx).value().trim().is_empty();
        sheet::body()
            .child(sheet::title(title))
            .child(Input::new(&self.input).aria_label("Name"))
            .child(sheet::buttons(label, enabled, false, cx))
    }
}

impl BotSidebar {
    pub(super) fn prompt(
        &self,
        prompt: SectionPrompt,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_edit_sections() {
            return;
        }
        let name = match prompt {
            SectionPrompt::Create { .. } => None,
            SectionPrompt::Rename(id) => {
                let Some(section) = self.roster.sections.get(id) else {
                    return;
                };
                Some(section.name.as_str())
            }
        };
        let view = cx.new(|cx| SectionName::new(name, window, cx));
        let generation = std::rc::Rc::downgrade(&self.generation);
        cx.subscribe(&view, move |sidebar, _, confirmed: &Confirmed, cx| {
            if generation.upgrade().is_none() {
                return;
            }
            let sections = &sidebar.roster.sections;
            let (moving, changes) = match &prompt {
                SectionPrompt::Create { moving } => {
                    if let Some(id) = moving
                        && sidebar.roster.by_id(id).is_none_or(|c| c.bot.is_archived)
                    {
                        return;
                    }
                    let member = moving
                        .as_deref()
                        .and_then(|id| sidebar.roster.by_id(id))
                        .map(|c| c.bot.id.as_str());
                    (
                        moving.as_deref(),
                        sections.create(Uuid::new_v4(), &confirmed.0, member),
                    )
                }
                SectionPrompt::Rename(id) => (None, sections.rename(*id, &confirmed.0)),
            };
            sidebar.change_sections(moving, changes, cx);
        })
        .detach();
        sheet::present(&view, window, cx);
    }

    pub(super) fn confirm_delete(&self, bot: &Bot, window: &mut Window, cx: &mut Context<Self>) {
        let title = format!("Delete {}?", bot.name);
        let bot = bot.clone();
        let generation = std::rc::Rc::downgrade(&self.generation);
        let sidebar = cx.weak_entity();
        window.open_alert_dialog(cx, move |alert, _, _| {
            let bot = bot.clone();
            let generation = generation.clone();
            let sidebar = sidebar.clone();
            alert
                .centered()
                .confirm()
                .title(title.clone())
                .description("Its chat and worktrees will be removed. Unpushed work will be lost.")
                .ok_text("Delete Bot")
                .ok_variant(ButtonVariant::Danger)
                .cancel_text("Cancel")
                .on_ok(move |_, _, cx| {
                    if generation.upgrade().is_some() {
                        let _ = sidebar.update(cx, |view, cx| view.delete(bot.clone(), cx));
                    }
                    true
                })
        });
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests;
