use std::rc::Rc;

use gpui::{App, Context, Entity, Window, prelude::*};

use super::{AddEvent, Entry, Page, ProjectPicker};
use crate::{
    ProjectEvent, ProjectPreferences, Selection,
    catalog::Project,
    git::{Checkout, CloneSheet},
};

impl ProjectPicker {
    pub fn checkout_needs_review(&self, cx: &App) -> bool {
        match &self.page {
            Page::Opening => self.error.is_some(),
            Page::Checkout(sheet) => sheet.read(cx).needs_review(),
            _ => false,
        }
    }

    pub(super) fn present_checkout(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Entry::Checkout(missing) = &self.entry else {
            return;
        };
        let sheet = match Checkout::resolve(missing, &self.catalog, &self.routes) {
            Ok(Checkout::Existing(project)) => return self.use_checkout(&project, cx),
            Ok(Checkout::Clone(destination)) => {
                cx.new(|cx| CloneSheet::for_send(destination, missing.source.is_none(), window, cx))
            }
            Ok(Checkout::Publish(plan)) => {
                cx.new(|cx| CloneSheet::publishing(plan, true, window, cx))
            }
            Err(error) => {
                self.error = Some(error.to_string());
                return;
            }
        };
        cx.subscribe(&sheet, Self::checkout_event).detach();
        let mut review = sheet.read(cx).needs_review();
        cx.observe(&sheet, move |_, sheet, cx| {
            let next = sheet.read(cx).needs_review();
            if review != next {
                review = next;
                cx.notify();
            }
        })
        .detach();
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
        cx.emit(ProjectEvent::Selected(Some(selection)));
    }

    pub fn remember_checkout(
        &self,
        previous: Option<&Selection>,
        selection: &Selection,
        cx: &mut App,
    ) -> bool {
        cx.global_mut::<ProjectPreferences>().remember_checkout(
            self.machine_id(),
            previous,
            selection,
            &self.catalog,
        )
    }
}
