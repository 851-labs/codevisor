use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Harness {
    pub id: String,
    pub name: String,
    enabled: Option<bool>,
    desired_enabled: Option<bool>,
    readiness: Option<Readiness>,
    auth: Option<Auth>,
}

#[derive(Clone, Debug, Deserialize)]
struct Readiness {
    state: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Auth {
    active_account_id: Option<String>,
    accounts: Vec<Account>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    id: String,
    label: String,
    #[serde(default)]
    is_active: bool,
}

impl Harness {
    pub fn available(&self) -> bool {
        self.enabled != Some(false) && self.ready()
    }

    pub fn needs_sign_in(&self) -> bool {
        self.enabled == Some(false)
            && self.ready()
            && self.desired_enabled.unwrap_or(self.readiness.is_some())
    }

    #[cfg(feature = "ui-frames")]
    pub(super) fn unambiguous_account(&self) -> bool {
        let Some(auth) = &self.auth else { return true };
        let mut active = auth.accounts.iter().filter(|account| account.is_active);
        let selected = active.next().map(|account| account.id.as_str());
        let pinned = auth.active_account_id.as_deref();
        active.next().is_none()
            && selected.zip(pinned).is_none_or(|(a, b)| a == b)
            && selected.or(pinned).is_none_or(|id| {
                !id.is_empty() && id.trim() == id && !id.chars().any(char::is_control)
            })
    }

    pub fn same_account(&self, other: &Self) -> bool {
        self.active_id() == other.active_id()
    }

    pub fn matches_session(&self, account: Option<&str>) -> bool {
        account
            .zip(self.active_id())
            .is_none_or(|(pinned, active)| pinned == active)
    }

    pub(crate) fn active_id(&self) -> Option<&str> {
        let auth = self.auth.as_ref()?;
        auth.active_account_id.as_deref().or_else(|| {
            auth.accounts
                .iter()
                .find(|account| account.is_active)
                .map(|account| account.id.as_str())
        })
    }

    pub fn account_label(&self, session_account: Option<&str>) -> Option<&str> {
        let auth = self.auth.as_ref()?;
        let id = session_account.or(auth.active_account_id.as_deref());
        auth.accounts
            .iter()
            .find(|account| id.map_or(account.is_active, |id| id == account.id))
            .map(|account| account.label.trim())
            .filter(|label| !label.is_empty())
    }

    fn ready(&self) -> bool {
        self.readiness
            .as_ref()
            .is_none_or(|status| status.state == "ready")
    }
}
