mod agent;
mod delivery;
mod profiles;
mod workflow;

pub(super) use profiles::Profiles;
pub(super) use workflow::Phase;

use super::{BotEditorOptions, Editor, Operation, Route, Target};
use anyhow::Result;
use desktop_core::Client;
use std::{future::Future, pin::Pin, sync::Arc};

pub type BotSandboxFuture<T> = Pin<Box<dyn Future<Output = Result<T>> + Send + 'static>>;

pub trait BotSandboxes: Send + Sync + 'static {
    fn profiles(&self, composer: Client) -> BotSandboxFuture<Vec<BotSandboxProfile>>;
    fn reserve(&self, request: BotSandboxRequest) -> Result<Arc<dyn BotSandboxReservation>>;
}

pub trait BotSandboxReservation: Send + Sync + 'static {
    fn start(&self) -> BotSandboxFuture<BotSandboxGuest>;
    fn claim(&self, workspace_id: String) -> BotSandboxFuture<()>;
    fn cancel(&self) -> BotSandboxFuture<()>;
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BotSandboxProfile {
    pub id: String,
    pub name: String,
    pub machine_noun: String,
    pub detail: Option<String>,
    pub unavailable: Option<String>,
}

#[derive(Clone)]
pub struct BotSandboxRequest {
    pub composer: Client,
    pub profile: BotSandboxProfile,
    pub sandbox_id: String,
    pub project_id: String,
    pub project_name: String,
    pub harness_id: String,
}

#[derive(Clone)]
pub struct BotSandboxGuest {
    pub sandbox_id: String,
    pub device_id: String,
    pub machine_id: String,
    pub client: Client,
}

impl BotEditorOptions {
    pub fn with_sandboxes(mut self, bridge: Arc<dyn BotSandboxes>) -> Self {
        self.sandboxes = Some(bridge);
        self
    }
}
