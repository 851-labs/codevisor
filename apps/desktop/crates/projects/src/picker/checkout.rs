use std::rc::Rc;

use gpui::{Context, Entity, Window, prelude::*};

use super::{AddEvent, Entry, Page, ProjectPicker};
use crate::{
    ProjectEvent, Selection,
    catalog::Project,
    git::{Checkout, CloneSheet},
};

impl ProjectPicker {
    pub(super) fn present_checkout(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Entry::Checkout(missing) = &self.entry else {
            return;
        };
        let sheet = match Checkout::resolve(missing, &self.catalog, &self.routes) {
            Ok(Checkout::Existing(project)) => return self.use_checkout(&project, cx),
            Ok(Checkout::Clone(destination)) => {
                cx.new(|cx| CloneSheet::new(destination, window, cx))
            }
            Ok(Checkout::Publish(plan)) => cx.new(|cx| CloneSheet::publishing(plan, window, cx)),
            Err(error) => {
                self.error = Some(error.to_string());
                return;
            }
        };
        cx.subscribe(&sheet, Self::checkout_event).detach();
        self.page = Page::Checkout(sheet);
        cx.notify();
    }

    fn checkout_event(
        &mut self,
        sender: Entity<CloneSheet>,
        event: &AddEvent,
        cx: &mut Context<Self>,
    ) {
        if !matches!(&self.page, Page::Checkout(page) if page == &sender)
            || !sender.read(cx).connected()
        {
            return;
        }
        match event {
            AddEvent::Cancel => cx.emit(ProjectEvent::Close),
            AddEvent::Added(project) => {
                Rc::make_mut(&mut self.catalog).adopt(project);
                self.use_checkout(project, cx);
            }
            _ => {}
        }
    }

    fn use_checkout(&self, project: &Project, cx: &mut Context<Self>) {
        let Entry::Checkout(missing) = &self.entry else {
            return;
        };
        let selection = Selection {
            id: project.id.clone(),
            name: project.name.clone(),
            new_worktree: missing.new_worktree,
        };
        self.selected(Some(selection), cx);
    }
}
