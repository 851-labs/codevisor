mod failure;
mod files;
mod load;
mod preferences;
mod snapshot;
mod sync;
mod view;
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
    input::{Input, InputEvent, InputState},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;
use std::{sync::Arc, time::Duration};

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
    work: Option<Task<()>>,
    mode: DiffMode,
    wrap: bool,
    focus: FocusHandle,
    branch: Entity<InputState>,
    picking: bool,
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
        let branch = cx.new(|cx| InputState::new(window, cx).placeholder("Search branches"));
        cx.subscribe_in(
            &branch,
            window,
            |this, _, event: &InputEvent, window, cx| {
                if this.picking
                    && matches!(event, InputEvent::PressEnter { .. })
                    && let Some(name) = this.branch_names(cx).first()
                {
                    this.change_base(name.to_string(), cx);
                    this.focus.focus(window, cx);
                }
                cx.notify();
            },
        )
        .detach();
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
            work: None,
            mode: DiffMode::Unified,
            wrap: false,
            focus: cx.focus_handle(),
            branch,
            picking: false,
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
            |this, result, _| {
                this.refs_work = None;
                if this.active() {
                    this.refs = result.ok();
                }
            },
        ));
        cx.notify();
    }

    fn branch_names(&self, cx: &App) -> Vec<&str> {
        self.refs
            .as_ref()
            .map(|refs| refs.matches(&self.branch.read(cx).value()))
            .unwrap_or_default()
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
                let previous = this
                    .changes
                    .page()
                    .map(|page| page.prepared.clone())
                    .unwrap_or_default();
                if !this.active() {
                    return;
                }
                let files_changed = matches!((&result,this.changes.page()),
                    (Ok(Some(next)), Some(current)) if !next.same_files(current));
                let Some(path_changed) = this.changes.finish(ticket, result) else {
                    return;
                };
                this.work = None;
                this.install(&previous, cx);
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

    fn install(&mut self, previous: &Arc<Prepared>, cx: &mut Context<Self>) {
        let Some(page) = self
            .changes
            .page()
            .filter(|page| !page.prepared.files.is_empty())
        else {
            self.state = None;
            return;
        };
        let prepared = &page.prepared;
        if Arc::ptr_eq(previous, prepared) {
            return;
        }
        let files = prepared.files.iter().map(|file| file.diff.clone());
        let viewed = &self.changes.preferences.viewed;
        let (collapse, expand) = viewed.reconcile(viewed, previous, prepared);
        if let Some(state) = &self.state {
            state.update(cx, |state, cx| {
                state.set_files(files, cx);
                state.set_files_collapsed(collapse, true, cx);
                state.set_files_collapsed(expand, false, cx);
            });
        } else {
            self.state = Some(cx.new(|cx| {
                let mut state = DiffState::new(files, cx)
                    .with_mode(self.mode)
                    .with_context_lines(Some(3));
                state.set_files_collapsed(collapse, true, cx);
                state
            }));
        }
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.changes.display = Display::Loading;
        self.state = None;
        self.picking = false;
        self.load(Load::Refresh, cx);
    }

    fn toggle_viewed(
        &mut self,
        path: &SharedString,
        visible: &Arc<Prepared>,
        cx: &mut Context<Self>,
    ) {
        let Display::Ready(page) = &self.changes.display else {
            return;
        };
        if !self.active() || !Arc::ptr_eq(visible, &page.prepared) {
            return;
        }
        let Some(file) = page.prepared.find(path).filter(|file| file.can_mark()) else {
            return;
        };
        let mark = self.changes.preferences.viewed.toggle(file, &page.data);
        self.changed(cx);
        if let Some(state) = &self.state {
            state.update(cx, |s, cx| s.set_file_collapsed(path, mark, cx));
        }
        cx.notify();
    }
}
