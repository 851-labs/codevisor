use super::{BotAccess, BotLists, BotMachine, Owner, SandboxDevice, SavedBots, Stored};
use desktop_bots::SandboxLink;
use desktop_machines::{SandboxPower, WorkspaceGuest};

impl BotAccess<'_> {
    pub(super) fn sandbox(&self, owner: &Owner) -> Option<&SandboxDevice> {
        self.access?.sandboxes.get(owner.device()?)
    }

    pub(super) fn guest_list(&self, saved: &Stored) -> Option<SavedBots> {
        let origin = saved.sandbox.as_ref()?;
        let device = saved.owner.device()?;
        let target = self.sandboxes.iter().find(|target| {
            let guest = target.guest();
            guest.device == device
                && guest.server == saved.list.server
                && guest.installation == saved.list.installation
                && guest.provider == origin.provider
                && guest.owner_device == origin.owner_device_id
        })?;
        let machine = BotMachine {
            account: self.account?.into(),
            device: device.into(),
            verified_key: self.key(&saved.owner)?.into(),
            sandbox: Some(SandboxLink {
                id: target.id().into(),
                workspace: target.workspace().into(),
                wake: target.power() == SandboxPower::Paused,
            }),
        };
        let list = saved.list.clone().with_connection(machine);
        (!list.is_empty()).then_some(list)
    }
}

impl BotLists {
    pub fn guests(
        &self,
        scope: &BotAccess<'_>,
        registered_key: impl Fn(&str) -> Option<String>,
    ) -> Vec<WorkspaceGuest> {
        let Some(home) = scope
            .connected
            .iter()
            .find(|owner| owner.direct_origin().is_none())
        else {
            return Vec::new();
        };
        self.unique(home, scope)
            .into_iter()
            .filter_map(|saved| {
                let origin = saved.sandbox.as_ref()?;
                let device = saved.owner.device()?;
                if scope.connected.contains(&&saved.owner) {
                    return None;
                }
                let workspaces = saved.list.active_workspaces();
                if workspaces.is_empty() {
                    return None;
                }
                Some(WorkspaceGuest {
                    server: saved.list.server.clone(),
                    installation: saved.list.installation.clone(),
                    device: device.into(),
                    public_key: registered_key(device)?,
                    provider: origin.provider.clone(),
                    owner_device: origin.owner_device_id.clone(),
                    checkout: None,
                    workspaces,
                })
            })
            .collect()
    }
}
