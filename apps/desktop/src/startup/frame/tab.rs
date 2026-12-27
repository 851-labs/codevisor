use super::Frame;
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Checkout;
use gpui::EntityId;
use same_file::Handle;
use serde::{Deserialize, Deserializer};
use std::{path::Path, sync::Arc};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NewTab {
    Tab,
    Right,
    Below,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TabLayout {
    Picker(NewTab),
    SideChat(NewTab),
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum TabView {
    Picker(EntityId),
    SideChat {
        launcher: EntityId,
        source: String,
        pane: String,
        reservation: String,
        checkout: TabCheckout,
    },
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct TabCheckout {
    pub id: String,
    project: String,
    pub root: String,
    folder: Arc<Handle>,
}

pub(super) fn placement<'de, D: Deserializer<'de>>(input: D) -> Result<Option<NewTab>, D::Error> {
    match String::deserialize(input)?.as_str() {
        "tab" => Ok(Some(NewTab::Tab)),
        "right" => Ok(Some(NewTab::Right)),
        "below" => Ok(Some(NewTab::Below)),
        _ => Err(serde::de::Error::custom("Choose tab, right or below.")),
    }
}

impl Frame {
    pub(crate) fn tab_layout(&self) -> Option<TabLayout> {
        self.new_tab
            .map(TabLayout::Picker)
            .or_else(|| self.side_chat.map(TabLayout::SideChat))
    }
}

impl TabCheckout {
    pub(crate) fn open(checkout: &Checkout) -> Result<Self> {
        Ok(Self {
            id: checkout.id.clone(),
            project: checkout
                .project_id
                .clone()
                .context("Missing checkout project.")?,
            root: checkout.path.clone(),
            folder: Arc::new(checked_folder(&checkout.path)?),
        })
    }
}

impl TabView {
    pub(super) fn verify_folder(&self) -> Result<()> {
        if let Self::SideChat { checkout, .. } = self {
            ensure!(
                checked_folder(&checkout.root)? == *checkout.folder,
                "The Side Chat checkout was replaced."
            );
        }
        Ok(())
    }
}

fn checked_folder(root: &str) -> Result<Handle> {
    let path = Path::new(root);
    ensure!(
        path.is_absolute()
            && path.parent().is_some()
            && path.is_dir()
            && path.canonicalize()?.as_os_str() == path.as_os_str(),
        "Side Chat requires an existing canonical checkout directory."
    );
    Handle::from_path(path).context("Could not open the Side Chat checkout.")
}
