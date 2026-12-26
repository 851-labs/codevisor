use desktop_core::{ConnectionId, navigation::DefaultChange};
use gpui::{App, Global};
use std::{collections::HashMap, rc::Rc};

#[derive(Clone)]
pub struct Member {
    pub connection: ConnectionId,
    pub project: String,
    pub folder: String,
    pub path: String,
    pub repository: String,
}

pub enum Edit {
    Saved {
        members: Vec<Member>,
        changes: Vec<DefaultChange>,
    },
    Cancel(Vec<u128>),
}

#[derive(Clone, Default, PartialEq, Eq)]
pub struct Status {
    pub offline: Rc<[OfflineCheckout]>,
    pub waiting: Vec<u128>,
    pub conflicts: Vec<u128>,
    pub saving: bool,
}

#[derive(PartialEq, Eq)]
pub struct OfflineCheckout {
    pub server: String,
    pub project: String,
    pub title: String,
    pub path: String,
    pub name: String,
    pub icon: Option<String>,
}

pub type Catalog = HashMap<String, Status>;
pub type Overview = HashMap<ConnectionId, Rc<Catalog>>;

pub fn repository_route(repo: &str) -> String {
    format!("repo|{repo}")
}

pub fn checkout_route(machine: &str, project: &str) -> String {
    format!("project|{machine}|{}", project.to_ascii_uppercase())
}
type Handler = Rc<dyn Fn(Edit, &mut App)>;

struct Sharing {
    on_edit: Handler,
    overview: Overview,
}

impl Global for Sharing {}

pub fn listen(cx: &mut App, on_edit: impl Fn(Edit, &mut App) + 'static) {
    cx.set_global(Sharing {
        on_edit: Rc::new(on_edit),
        overview: Overview::default(),
    });
}

pub fn publish(overview: Overview, cx: &mut App) {
    if cx
        .try_global::<Sharing>()
        .is_some_and(|state| state.overview != overview)
    {
        cx.global_mut::<Sharing>().overview = overview;
        cx.refresh_windows();
    }
}

pub fn catalog(connection: ConnectionId, cx: &App) -> Option<&Catalog> {
    cx.try_global::<Sharing>()?
        .overview
        .get(&connection)
        .map(Rc::as_ref)
}

pub fn status<'a>(connection: ConnectionId, route: &str, cx: &'a App) -> Option<&'a Status> {
    catalog(connection, cx)?.get(route)
}

impl Edit {
    pub fn submit(self, cx: &mut App) {
        if let Some(sharing) = cx.try_global::<Sharing>() {
            let handler = sharing.on_edit.clone();
            cx.defer(move |cx| handler(self, cx));
        }
    }
}
