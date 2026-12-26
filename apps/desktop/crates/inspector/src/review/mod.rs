mod branches;
mod failure;
mod files;
mod load;
mod preferences;
mod snapshot;
mod sync;
mod view;
mod viewport;
use load::{Changes, Display, Load};
use preferences::{Binding, Preferences};

use crate::{
    InspectorEvent,
    git::{Refs, Scope},
    paths,
    widgets::*,
};
use desktop_core::Client;
use desktop_ui::{column, muted, row, run};
use files::{Prepared, Viewed};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    diff::{Diff, DiffMode, DiffState},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;
use std::{cell::RefCell, rc::Rc, sync::Arc, time::Duration};

pub struct Review {
    client: Client,
    cwd: String,
    changes: Changes,
    profile: Option<crate::InspectorProfile>,
    binding: Option<Binding>,
    sync_error: Option<String>,
    refs: Option<Refs>,
    refs_work: Option<Task<()>>,
    project_base: Option<String>,
    state: Option<Entity<DiffState>>,
    folds: files::Folds,
    reading: Rc<RefCell<viewport::Reading>>,
    work: Option<Task<()>>,
    mode: DiffMode,
    wrap: bool,
    focus: FocusHandle,
    branches: Option<branches::Menu>,
}

pub(crate) struct Changed;

impl Focusable for Review {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl EventEmitter<Changed> for Review {}
impl EventEmitter<InspectorEvent> for Review {}

impl Review {
    pub fn new(
        client: Client,
        cwd: String,
        path: String,
        profile: Option<crate::InspectorProfile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let target = preferences::target(&cwd, &path);
        let mut review = Self {
            client,
            cwd,
            changes: Changes::new(target),
            profile,
            binding: None,
            sync_error: None,
            project_base: None,
            refs: None,
            refs_work: None,
            state: None,
            folds: Default::default(),
            reading: Default::default(),
            work: None,
            mode: DiffMode::Unified,
            wrap: false,
            focus: cx.focus_handle(),
            branches: None,
        };
        cx.on_focus_lost(window, |review, window, cx| {
            if !window.focused(cx).is_some_and(|h| h.is_rendered(window))
                && let Some(target) = window.focus_lost_restore_target(cx)
                && review.focus.contains(&target, window)
            {
                target.focus(window, cx);
                window.defer(cx, |window, _| window.refresh());
            }
        })
        .detach();
        review.load_refs(cx);
        review.load(Load::Refresh, cx);
        cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                let alive = cx.update(|window, cx| {
                    weak.update(cx, |this, cx| {
                        if window.is_window_active() && this.focus.is_rendered(window) {
                            this.load(Load::Poll, cx);
                        }
                    })
                    .is_ok()
                });
                if !matches!(alive, Ok(true)) {
                    break;
                }
            }
        })
        .detach();
        review
    }

    fn load_refs(&mut self, cx: &mut Context<Self>) {
        if !self.active() || self.refs_work.is_some() {
            return;
        }
        let url = paths::fs("git/refs", &self.cwd);
        let client = self.client.clone();
        self.refs_work = Some(run(
            cx,
            async move { client.get(&url).await },
            |this, result, cx| {
                this.refs_work = None;
                if this.active() {
                    this.refs = result.ok();
                    this.receive_branches(cx);
                }
            },
        ));
        cx.notify();
    }

    fn base_name(&self) -> Option<&str> {
        self.requested_base()
            .or_else(|| self.changes.page()?.data.base.as_deref())
            .or_else(|| self.refs.as_ref()?.default_base.as_deref())
    }

    fn load(&mut self, load: Load, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        if matches!(load, Load::Poll)
            && (self.work.is_some() || (self.client.is_runner() && self.changes.page().is_none()))
        {
            return;
        }
        let Some(request) = self.changes.begin(load) else {
            return;
        };
        let ticket = request.ticket;
        self.work = Some(run(
            cx,
            request.run(
                self.client.clone(),
                self.changes.preferences.mode,
                self.cwd.clone(),
                self.requested_base().map(str::to_owned),
            ),
            move |this, result, cx| {
                let previous = this.changes.page().cloned();
                if !this.active() {
                    return;
                }
                let files_changed = matches!((&result,this.changes.page()),
                    (Ok(Some(next)), Some(current)) if !next.same_files(current));
                let Some(path_changed) = this.changes.finish(ticket, result) else {
                    return;
                };
                this.work = None;
                if previous.is_some()
                    && matches!(&this.changes.display, Display::Failed(e) if e.kind == failure::Kind::UnknownBase)
                {
                    this.branches = None;
                }
                this.install(previous.as_ref(), cx);
                if files_changed {
                    cx.emit(InspectorEvent::ComparisonFilesChanged);
                }
                if path_changed {
                    this.changed(cx);
                }
            },
        ));
        if !matches!(self.changes.display, Display::Ready(_)) {
            cx.notify();
        }
    }

    fn install(&mut self, previous: Option<&snapshot::Page>, cx: &mut Context<Self>) {
        let folds = std::mem::take(&mut self.folds);
        let Some(page) = self
            .changes
            .page()
            .filter(|page| !page.prepared.files.is_empty())
        else {
            self.state = None;
            return;
        };
        let prepared = &page.prepared;
        if previous.is_some_and(|old| Arc::ptr_eq(&old.prepared, prepared)) {
            return;
        }
        let files = prepared.files.iter().map(|file| file.diff.clone());
        let viewed = &self.changes.preferences.viewed;
        if let (Some(state), Some(previous)) = (&self.state, previous)
            && previous.data.repository_root == page.data.repository_root
        {
            let (collapse, expand) = viewed.reconcile(viewed, &previous.prepared, prepared);
            let mut reading = self.reading.take();
            state.update(cx, |state, cx| {
                let position = viewport::Viewport::capture(previous, page, state, &mut reading);
                state.set_files(files, cx);
                state.set_files_collapsed(collapse, true, cx);
                state.set_files_collapsed(expand, false, cx);
                position.restore(state, &mut reading, cx);
            });
            self.reading = Rc::new(RefCell::new(reading));
        } else {
            self.reading = Default::default();
            let collapse = folds.restore(page, viewed);
            self.state = Some(cx.new(|cx| {
                let mut state = DiffState::new(files, cx)
                    .with_mode(self.mode)
                    .with_context_lines(Some(viewport::CONTEXT))
                    .with_min_collapsed_lines(viewport::MIN_FOLD)
                    .with_expansion_lines(viewport::STEP);
                state.set_files_collapsed(collapse, true, cx);
                state
            }));
        }
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        if let (Some(state), Some(page)) = (&self.state, self.changes.page()) {
            let state = state.read(cx);
            self.folds = files::Folds::capture(page, &self.changes.preferences.viewed, |path| {
                state.is_file_collapsed(path)
            });
        }
        self.changes.display = Display::Loading;
        self.state = None;
        self.branches = None;
        self.load(Load::Refresh, cx);
    }

    fn toggle_viewed(
        &mut self,
        path: &SharedString,
        visible: &Arc<Prepared>,
        checked: bool,
        cx: &mut Context<Self>,
    ) -> bool {
        let Display::Ready(page) = &self.changes.display else {
            return false;
        };
        if !self.active() || !Arc::ptr_eq(visible, &page.prepared) {
            return false;
        }
        let Some(file) = page.prepared.find(path).filter(|file| file.can_mark()) else {
            return false;
        };
        if self.changes.preferences.viewed.has(file) != checked {
            return false;
        }
        let mark = self.changes.preferences.viewed.toggle(file, &page.data);
        self.changed(cx);
        if let Some(state) = &self.state {
            state.update(cx, |s, cx| s.set_file_collapsed(path, mark, cx));
        }
        cx.notify();
        true
    }
}
