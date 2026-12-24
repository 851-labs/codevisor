use super::Delivery;
use crate::{
    projects::Project,
    sheet::{self, Sheet},
};
use desktop_ui::{column, muted};
use gpui::{App, Context, DismissEvent, Entity, EventEmitter, Render, Window, prelude::*, px};

pub(super) struct Review {
    title: String,
    detail: String,
    action: &'static str,
}

pub(super) struct Confirmed;

impl EventEmitter<DismissEvent> for Review {}
impl EventEmitter<Confirmed> for Review {}

impl Review {
    pub fn remote(delivery: &Delivery, name: &str, move_agents: bool) -> Option<Self> {
        let name = name.trim();
        let (to, bot) = match delivery {
            Delivery::Current => return None,
            Delivery::CreateOn(to, _) => {
                return Some(Self {
                    title: format!("Create on {}?", to.label()),
                    detail: format!(
                        "{name} will start with no projects. You can add projects later in bot settings."
                    ),
                    action: "Create Bot",
                });
            }
            Delivery::ForkTo(to, _, bot) => (to, bot),
        };
        let mut detail = format!(
            "Copy {}’s conversation and files to {name} on {}.",
            bot.name,
            to.label()
        );
        if !bot.projects.is_empty() {
            let projects = bot
                .projects
                .iter()
                .map(|checkout| checkout.folder_name.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            detail.push_str(&format!(
                " The fork will set up or reuse {projects} on {}.",
                to.label()
            ));
        }
        detail.push_str(if move_agents {
            " All agents will transfer to the new bot."
        } else {
            " All agents will stay with the original bot."
        });
        Some(Self {
            title: format!("Fork on {}?", to.label()),
            detail,
            action: "Fork Bot",
        })
    }

    pub fn project(bot: &str, machine: &str, project: &Project, adding: bool) -> Self {
        let name = &project.name;
        if adding {
            Self {
                title: format!("Add {name} to {bot}?"),
                detail: format!(
                    "Create a read-only checkout on {machine} from {}.",
                    project.git_folder().unwrap_or(name)
                ),
                action: "Add Project",
            }
        } else {
            Self {
                title: format!("Remove {name} from {bot}?"),
                detail: format!(
                    "Remove the bot’s checkout on {machine}. The original project folder will stay in place."
                ),
                action: "Remove Project",
            }
        }
    }

    pub fn open(self, window: &mut Window, cx: &mut App) -> Entity<Self> {
        let view = cx.new(|_| self);
        sheet::present(&view, window, cx);
        view
    }
}

impl Sheet for Review {
    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(Confirmed);
        cx.emit(DismissEvent);
    }
}

impl Render for Review {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        sheet::body()
            .child(
                column()
                    .id("review-details")
                    .w_full()
                    .gap(px(12.))
                    .max_h(px(240.))
                    .overflow_y_scroll()
                    .child(sheet::title(self.title.clone()))
                    .child(muted(self.detail.clone(), cx)),
            )
            .child(sheet::buttons(self.action, true, false, cx))
    }
}
