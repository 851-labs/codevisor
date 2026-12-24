use crate::editor::Route;
use crate::sheet::{self, Sheet};
use desktop_core::segment;
use desktop_ui::{column, icon, muted, row, run};
use gpui::{
    App, Context, DismissEvent, Entity, EventEmitter, IntoElement, Render, Role, Task, Window, div,
    prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    spinner::Spinner,
};
use gpui_kit_assets::IconName;
use serde::Deserialize;

pub(super) struct Folders {
    target: Route,
    listing: Option<Listing>,
    loading: Option<Task<()>>,
    error: Option<String>,
}

pub(super) struct Folder(pub String);

#[derive(Deserialize)]
struct Listing {
    path: String,
    parent: Option<String>,
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    path: String,
    is_git_repo: bool,
}

impl EventEmitter<Folder> for Folders {}
impl EventEmitter<DismissEvent> for Folders {}

impl Sheet for Folders {
    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if let Err(error) = self.target.check() {
            self.error = Some(error.to_string());
            cx.notify();
            return;
        }
        if let Some(listing) = &self.listing
            && self.loading.is_none()
        {
            cx.emit(Folder(listing.path.clone()));
            cx.emit(DismissEvent);
        }
    }
}

impl Folders {
    pub fn open(target: Route, window: &mut Window, cx: &mut App) -> Entity<Self> {
        let view = cx.new(|cx| {
            let mut folders = Self {
                target,
                listing: None,
                loading: None,
                error: None,
            };
            folders.navigate(None, cx);
            folders
        });
        sheet::present(&view, window, cx);
        view
    }

    fn navigate(&mut self, path: Option<&str>, cx: &mut Context<Self>) {
        let url = path
            .map(|path| format!("/v1/fs/list?path={}", segment(path)))
            .unwrap_or_else(|| "/v1/fs/list".to_owned());
        let target = self.target.clone();
        self.error = None;
        self.loading = Some(run(
            cx,
            async move {
                let listing = target.verified().await?.get(&url).await?;
                target.check()?;
                Ok(listing)
            },
            |view, result, _| {
                view.loading = None;
                match result {
                    Ok(listing) => view.listing = Some(listing),
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }
}

impl Render for Folders {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut content = sheet::body().child(sheet::title(format!(
            "Choose Folder on {}",
            self.target.name()
        )));
        if let Some(listing) = &self.listing {
            let hover = cx.theme().list_hover;
            let location = row()
                .gap(px(8.))
                .when_some(listing.parent.clone(), |row, parent| {
                    row.child(
                        Button::new("up")
                            .small()
                            .ghost()
                            .icon(IconName::ArrowUp)
                            .tooltip("Parent Folder")
                            .on_click(
                                cx.listener(move |view, _, _, cx| view.navigate(Some(&parent), cx)),
                            ),
                    )
                })
                .child(muted(listing.path.clone(), cx).truncate());
            let rows = listing.entries.iter().map(|entry| {
                let path = entry.path.clone();
                let symbol = if entry.is_git_repo {
                    IconName::FolderGit2
                } else {
                    IconName::Folder
                };
                row()
                    .id(path.clone())
                    .h(px(30.))
                    .flex_shrink_0()
                    .rounded(px(5.))
                    .gap(px(8.))
                    .px(px(6.))
                    .cursor_pointer()
                    .role(Role::Button)
                    .aria_label(entry.name.clone())
                    .tab_index(0)
                    .hover(move |s| s.bg(hover))
                    .child(icon(symbol, 16.).text_color(cx.theme().primary))
                    .child(div().flex_1().truncate().child(entry.name.clone()))
                    .child(icon(IconName::ChevronRight, 13.))
                    .on_click(cx.listener(move |view, _, _, cx| view.navigate(Some(&path), cx)))
            });
            content = content.child(location).child(
                column()
                    .id(format!("folders-{}", listing.path))
                    .h(px(280.))
                    .overflow_y_scroll()
                    .children(rows),
            );
        }
        content
            .when(self.loading.is_some(), |d| d.child(Spinner::new().small()))
            .when_some(self.error.clone(), |d, error| {
                d.child(sheet::error(error, cx))
            })
            .child(sheet::buttons(
                "Choose",
                self.listing.is_some() && self.loading.is_none(),
                false,
                cx,
            ))
    }
}
