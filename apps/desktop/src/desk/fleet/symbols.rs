use super::{Client, ConnectionId, Context, Desk, Machine};
use crate::profile::sidebar::{Owner, projects::Fleet, workspaces::Offer};
use desktop_icons::Symbol;
use std::rc::Rc;

#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct SidebarSymbols(Rc<[MachineSymbol]>);

#[derive(PartialEq, Eq)]
struct MachineSymbol {
    owner: Owner,
    connection: Option<ConnectionId>,
    symbol: Symbol,
}

impl SidebarSymbols {
    pub(crate) fn new(fleet: &Fleet<'_>, offers: &[Offer]) -> Self {
        let live = fleet
            .online
            .iter()
            .filter_map(|(scope, (machine, client))| {
                let owner = scope.owner();
                let device = owner.device().or(fleet.access.local_device_id.as_deref())?;
                if machine.id != owner.server
                    || machine.machine_id.as_deref() != owner.instance()
                    || !client.matches_server(&owner.server, owner.instance(), Some(device))
                {
                    return None;
                }
                Self::resolve(fleet, owner, device, Some(client.connection_id()))
            });
        let saved = offers.iter().filter_map(|offer| {
            let owner = offer.owner();
            Self::resolve(fleet, owner, owner.device()?, None)
        });
        Self(live.chain(saved).collect())
    }

    fn resolve(
        fleet: &Fleet<'_>,
        owner: &Owner,
        device: &str,
        connection: Option<ConnectionId>,
    ) -> Option<MachineSymbol> {
        let labels = &fleet.access.labels;
        let label = labels.get(device)?;
        if label.server.as_deref().is_some_and(|id| id != owner.server)
            || labels.iter().any(|(other, label)| {
                other != device
                    && label
                        .server
                        .as_deref()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&owner.server))
            })
        {
            return None;
        }
        let icon = match label.icon.as_deref()? {
            "cloud.fill" => "cloud",
            icon => icon,
        };
        Some(MachineSymbol {
            owner: owner.clone(),
            connection,
            symbol: desktop_icons::machine(Some(icon)),
        })
    }

    pub(in crate::desk) fn symbol(
        &self,
        owner: &Owner,
        connection: Option<ConnectionId>,
    ) -> Symbol {
        self.lookup(owner, connection)
            .unwrap_or_else(|| desktop_icons::machine(None))
    }

    fn lookup(&self, owner: &Owner, connection: Option<ConnectionId>) -> Option<Symbol> {
        self.0
            .iter()
            .find(|entry| entry.connection == connection && &entry.owner == owner)
            .map(|entry| entry.symbol)
    }

    pub(in crate::desk) fn live(
        &self,
        owner: &Owner,
        machine: &Machine,
        client: &Client,
        approved: bool,
    ) -> Symbol {
        if machine.id != owner.server
            || machine.machine_id.as_deref() != owner.instance()
            || !client.matches_server(&owner.server, owner.instance(), owner.device())
        {
            return desktop_icons::machine(None);
        }
        if approved && let Some(icon) = self.lookup(owner, Some(client.connection_id())) {
            return icon;
        }
        if owner.device().is_none() && !client.is_relayed() {
            return desktop_icons::machine(machine.icon.as_deref());
        }
        desktop_icons::machine(None)
    }
}

impl Desk {
    pub(crate) fn sidebar_symbols(&self) -> &SidebarSymbols {
        &self.sidebar_symbols
    }

    pub(crate) fn set_sidebar_symbols(&mut self, symbols: SidebarSymbols, cx: &mut Context<Self>) {
        if self.sidebar_symbols != symbols {
            self.sidebar_symbols = symbols;
            cx.notify();
        }
    }

    pub(in crate::desk) fn machine_symbol(&self) -> Symbol {
        if self.verified_navigation().is_none() {
            return desktop_icons::machine(None);
        }
        self.sidebar_symbols.live(
            &self.owner,
            &self.machine,
            &self.client,
            self.participates_in_fleet(),
        )
    }
}
