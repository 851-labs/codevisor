use super::BrowserProfile;
use crate::{cookies::Profiles, platform};
use gpui::{App, Task};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, io, path::Path};

#[derive(Clone, Hash, Eq, PartialEq, Serialize, Deserialize)]
pub(super) enum Owner {
    Machine(String),
    Origin(String),
}

impl Owner {
    pub(super) fn parts(&self) -> (&str, &str) {
        match self {
            Self::Machine(id) => ("machine", id),
            Self::Origin(origin) => ("origin", origin),
        }
    }
}

impl BrowserProfile {
    pub(crate) fn register_store(&self, cx: &mut App) -> Task<io::Result<()>> {
        let Some(root) = &self.root else {
            return Task::ready(Err(io::Error::other("Missing browser profile directory")));
        };
        submit(root, Operation::Open(self.clone()), cx)
    }
}

pub(super) fn reset(root: &Path, keys: BTreeSet<String>, cx: &mut App) -> Task<io::Result<()>> {
    let profiles = cx.default_global::<Profiles>();
    for key in &keys {
        profiles.retire(key);
    }
    submit(root, Operation::Reset(keys), cx)
}

fn submit(root: &Path, operation: Operation, cx: &mut App) -> Task<io::Result<()>> {
    use gpui::AppContext;
    let (command, pending) = super::disk::stores::request(operation);
    let _ = super::writer(root, cx).try_send(command);
    let (reply, finished) = futures::channel::oneshot::channel();
    cx.spawn(async move |_cx| {
        #[cfg(target_os = "linux")]
        let result = pending
            .finish(async |key: &str| {
                _cx.update(|cx| platform::reset(BTreeSet::from([key.to_owned()]), cx))
                    .await
            })
            .await;
        #[cfg(not(target_os = "linux"))]
        let result = pending.finish(platform::clear_store).await;
        let _ = reply.send(result);
    })
    .detach();
    cx.background_spawn(async move { finished.await.map_err(io::Error::other)? })
}

pub(super) enum Operation {
    Open(BrowserProfile),
    Reset(BTreeSet<String>),
}

#[cfg(test)]
mod tests;
