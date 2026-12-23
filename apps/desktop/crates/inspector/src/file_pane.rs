use crate::{InspectorEvent, editor::Source, paths, review::Review, tree::Tree, widgets::*};
use desktop_core::Client;
use desktop_ui::{column, row};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName as I;

/// A full-size editor, directory browser, or Git comparison. Subscribe to
/// InspectorEvent on this entity too for navigation from links and the explorer.
pub struct FilePane {
    client: Client,
    cwd: String,
    path: String,
    content: AnyView,
    explorer: Option<Entity<Tree>>,
    show_explorer: bool,
    browsing: bool,
    diff: bool,
}

impl EventEmitter<InspectorEvent> for FilePane {}

impl FilePane {
    pub fn new(
        client: Client,
        cwd: String,
        path: String,
        diff: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let browsing = !diff
            && (path.is_empty() || path == cwd || path.ends_with('/') || path.ends_with('\\'));
        let path = if path.is_empty() {
            cwd.clone()
        } else {
            paths::absolute(&cwd, &path)
        };
        let content = if diff {
            forward(
                cx.new(|cx| Review::new(client.clone(), cwd.clone(), path.clone(), window, cx)),
                cx,
            )
        } else if browsing {
            forward(
                cx.new(|cx| Tree::new(client.clone(), path.clone(), window, cx)),
                cx,
            )
        } else {
            forward(
                cx.new(|cx| Source::new(client.clone(), path.clone(), window, cx)),
                cx,
            )
        };
        Self {
            client,
            cwd,
            path,
            content,
            explorer: None,
            show_explorer: false,
            browsing,
            diff,
        }
    }

    fn toggle_explorer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.browsing {
            return;
        }
        self.show_explorer = !self.show_explorer;
        if self.show_explorer {
            if let Some(explorer) = &self.explorer {
                explorer.update(cx, |tree, cx| tree.refresh(cx));
            } else {
                let tree =
                    cx.new(|cx| Tree::new(self.client.clone(), self.cwd.clone(), window, cx));
                forward(tree.clone(), cx);
                self.explorer = Some(tree);
            }
        }
        cx.notify();
    }
}

fn forward<T: Render + EventEmitter<InspectorEvent>>(
    child: Entity<T>,
    cx: &mut Context<FilePane>,
) -> AnyView {
    cx.subscribe(&child, |this, _, event: &InspectorEvent, cx| {
        if matches!(event, InspectorEvent::OpenFile(_)) {
            this.show_explorer = false;
            cx.notify();
        }
        cx.emit(event.clone());
    })
    .detach();
    child.into()
}

impl Render for FilePane {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let title = if self.browsing {
            "Open File".into()
        } else if self.path == self.cwd {
            "Changes".into()
        } else {
            paths::relative(&self.cwd, &self.path)
        };
        let bar = row()
            .w_full()
            .h(px(35.))
            .flex_shrink_0()
            .gap(px(5.))
            .px(px(8.))
            .text_size(px(12.))
            .border_b_1()
            .border_color(cx.theme().border)
            .when(!self.browsing, |s| {
                s.child(
                    tool("explorer", I::PanelLeft, "Open file explorer", cx)
                        .when(self.show_explorer, |s| s.bg(cx.theme().accent))
                        .on_click(cx.listener(|this, _, win, cx| this.toggle_explorer(win, cx))),
                )
            })
            .child(label(title).font_weight(FontWeight::SEMIBOLD))
            .when(!self.diff && !self.browsing, |s| {
                s.child(
                    tool("diff", I::GitCompare, "View changes", cx).on_click(cx.listener(
                        |this, _, _, cx| cx.emit(InspectorEvent::OpenDiff(this.path.clone())),
                    )),
                )
            })
            .child(
                tool("copy-path", I::Copy, "Copy path", cx)
                    .on_click(cx.listener(|this, _, _, cx| copy(this.path.clone(), cx))),
            )
            .child(
                tool(
                    "insert-path",
                    I::MessageSquarePlus,
                    "Insert path in chat",
                    cx,
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.emit(InspectorEvent::Insert(paths::relative(
                        &this.cwd, &this.path,
                    )))
                })),
            );
        column()
            .id("file-pane")
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, win, cx| {
                if event.keystroke.key == "o"
                    && event.keystroke.modifiers.secondary(cx)
                    && !this.browsing
                {
                    this.toggle_explorer(win, cx);
                    cx.stop_propagation();
                }
            }))
            .child(bar)
            .child(
                row()
                    .w_full()
                    .min_h_0()
                    .flex_1()
                    .items_stretch()
                    .when(self.show_explorer, |s| {
                        s.when_some(self.explorer.clone(), |s, tree| {
                            s.child(
                                div()
                                    .w(px(265.))
                                    .max_w(relative(0.5))
                                    .h_full()
                                    .pt(px(8.))
                                    .border_r_1()
                                    .border_color(cx.theme().border)
                                    .child(tree),
                            )
                        })
                    })
                    .child(
                        div()
                            .min_w_0()
                            .h_full()
                            .flex_1()
                            .child(self.content.clone()),
                    ),
            )
    }
}
