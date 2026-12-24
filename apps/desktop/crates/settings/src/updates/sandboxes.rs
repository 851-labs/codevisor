use super::*;
use status::Phase;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Origin {
    provider: String,
    owner_device_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    id: String,
    provider: String,
    machine_id: Option<String>,
    device_id: Option<String>,
    account_id: Option<String>,
    state: String,
    power: Option<String>,
    runner: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
struct Account {
    id: String,
    provider: String,
    label: Option<String>,
    identity: Option<String>,
}

#[derive(Default, Deserialize)]
pub(super) struct Accounts {
    accounts: Vec<Account>,
}

#[derive(Default)]
pub(super) struct Catalog {
    records: Vec<Record>,
    accounts: Vec<Account>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Exclusion {
    Inactive,
    Unavailable(&'static str),
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Key {
    provider: String,
    account: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct RunnerIdentity {
    pub project: String,
    pub provider_machine: String,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Sandbox {
    pub key: Key,
    title: String,
    owner: Option<String>,
    record: Option<String>,
    device: Option<String>,
    runner: Option<RunnerIdentity>,
}

pub(super) struct Group {
    pub id: String,
    pub title: String,
    pub machines: Vec<Machine>,
}

impl Catalog {
    pub async fn load(source: &Peer) -> Self {
        let Ok(client) = source.client() else {
            return Self::default();
        };
        let records = client
            .get::<Vec<Record>>("/v1/sandboxes")
            .await
            .unwrap_or_default();
        let accounts =
            if source.connected() && records.iter().any(|record| record.account_id.is_some()) {
                client
                    .get::<Accounts>("/v1/sandbox-accounts")
                    .await
                    .unwrap_or_default()
                    .accounts
            } else {
                vec![]
            };
        Self { records, accounts }
    }

    pub fn resolve(
        &self,
        id: &str,
        device: Option<&str>,
        origin: Option<&Origin>,
    ) -> Result<Option<Sandbox>, Exclusion> {
        let mut matches = self.records.iter().filter(|r| {
            r.machine_id.as_deref() == Some(id)
                || (device.is_some() && r.device_id.as_deref() == device)
        });
        let record = matches.next();
        if matches.next().is_some() {
            return Err(Exclusion::Unavailable("Couldn’t verify this sandbox."));
        }
        if let Some(record) = record {
            if record
                .machine_id
                .as_deref()
                .is_some_and(|machine| machine != id && machine.strip_prefix("cloud:") != device)
            {
                return Err(Exclusion::Unavailable("The sandbox machine changed."));
            }
            if record.state != "ready" || record.power.is_some() {
                return Err(Exclusion::Inactive);
            }
            if record.runner.is_some() {
                return Err(Exclusion::Unavailable(
                    "Runner updates require Codevisor Cloud.",
                ));
            }
            if origin.is_some_and(|o| o.provider != record.provider) {
                return Err(Exclusion::Unavailable("The sandbox provider changed."));
            }
        }
        if record.is_none() && origin.is_some_and(|o| o.owner_device_id == "codevisor-cloud") {
            return Err(Exclusion::Unavailable(
                "Couldn’t verify the Cloud sandbox’s update method.",
            ));
        }
        let provider = match (origin, record) {
            (Some(origin), _) => &origin.provider,
            (None, Some(record)) => &record.provider,
            (None, None) => return Ok(None),
        };
        if !routes::valid_id(provider)
            || origin.is_some_and(|o| !routes::valid_id(&o.owner_device_id))
        {
            return Err(Exclusion::Unavailable(
                "Couldn’t verify the sandbox provider.",
            ));
        }

        let account = record.and_then(|r| r.account_id.clone());
        let title = account_title(provider, account.as_deref(), &self.accounts);
        Ok(Some(Sandbox {
            key: Key {
                provider: provider.clone(),
                account,
            },
            title,
            runner: None,
            owner: origin.map(|o| o.owner_device_id.clone()),
            record: record.map(|r| r.id.clone()),
            device: record
                .and_then(|r| r.device_id.clone())
                .or_else(|| device.map(str::to_owned)),
        }))
    }
}

fn account_title(provider: &str, account: Option<&str>, accounts: &[Account]) -> String {
    let mut title = provider_name(provider).to_owned();
    if let Some(account) = account
        && let Some(name) = accounts
            .iter()
            .find(|a| a.id == account && a.provider == provider)
            .and_then(|a| a.identity.as_ref().or(a.label.as_ref()))
            .filter(|s| !s.trim().is_empty())
    {
        title.push_str(&format!(" · {name}"));
    }
    title
}

fn provider_name(provider: &str) -> &str {
    match provider {
        "e2b" => "E2B",
        "modal" => "Modal",
        "daytona" => "Daytona",
        "vercel" => "Vercel Sandbox",
        "instabox" => "InstaBox",
        "runpod" => "Runpod",
        "tart" => "Tart",
        "tart-orchard" => "Tart Orchard",
        "apple-container" => "Apple Containers",
        _ => provider,
    }
}

impl Sandbox {
    pub fn runner(
        provider: &str,
        account: Option<String>,
        accounts: &Accounts,
        id: &str,
        device: &str,
        identity: RunnerIdentity,
    ) -> Self {
        Self {
            title: account_title(provider, account.as_deref(), &accounts.accounts),
            key: Key {
                provider: provider.to_owned(),
                account,
            },
            owner: Some("codevisor-cloud".into()),
            record: Some(id.to_owned()),
            device: Some(device.to_owned()),
            runner: Some(identity),
        }
    }

    pub fn matches_device(&self, actual: Option<&str>) -> bool {
        self.device
            .as_deref()
            .is_none_or(|expected| Some(expected) == actual)
    }
}

impl Group {
    pub fn new(sandbox: &Sandbox) -> Self {
        let account = sandbox
            .key
            .account
            .as_deref()
            .map(segment)
            .unwrap_or_default();
        Self {
            id: format!("sandbox-update/{}/{account}", sandbox.key.provider),
            title: sandbox.title.clone(),
            machines: vec![],
        }
    }

    pub fn available(&self) -> bool {
        self.machines.iter().any(|m| m.state.summary().server)
    }

    pub fn unchecked(&self) -> bool {
        self.machines.iter().any(|m| m.state.server.is_none())
    }

    pub fn status(&self) -> (Phase, String) {
        if let Some(active) = self.machines.iter().find(|m| m.state.in_progress()) {
            let (message, progress) = active.state.activity();
            let phase = Phase::Working(format!("{} · {message}", active.host.name), progress);
            let detail = phase.detail(String::new());
            return (phase, detail);
        }
        let failures: Vec<_> = self
            .machines
            .iter()
            .filter_map(|machine| {
                let error = machine.state.server.as_ref()?.phase.failure()?;
                Some((&machine.host.name, error))
            })
            .collect();
        let detail = match failures.as_slice() {
            [] => return (Phase::Idle, self.versions()),
            [(name, _)] => format!("{name} failed to update"),
            _ => format!("{} updates failed", failures.len()),
        };
        let messages = failures
            .into_iter()
            .map(|(name, error)| format!("{name} · {error}"))
            .collect::<Vec<_>>()
            .join("\n\n");
        (Phase::Failed(messages), detail)
    }

    fn versions(&self) -> String {
        let running = self.machines.len();
        let pending: Vec<_> = self
            .machines
            .iter()
            .filter_map(|m| m.state.server.as_ref())
            .filter(|s| s.version.update_available)
            .collect();
        let detail = if self.unchecked() {
            "Couldn’t check all versions".to_owned()
        } else if pending.is_empty() {
            "Up to date".to_owned()
        } else if pending.len() == running
            && let Some(version) = &pending[0].version.latest_version
            && pending
                .iter()
                .all(|s| s.version.latest_version.as_ref() == Some(version))
        {
            format!("{version} available")
        } else {
            format!("{} to update", pending.len())
        };
        format!("{running} running · {detail}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use actions::Job;

    fn origin() -> Origin {
        Origin {
            provider: "e2b".into(),
            owner_device_id: "codevisor-cloud".into(),
        }
    }

    fn record(id: &str, account: &str) -> Value {
        json!({
            "id":format!("box-{id}"), "machineId":id, "deviceId":format!("device-{id}"),
            "state":"ready", "provider":"e2b", "accountId":account
        })
    }

    fn catalog(records: Vec<Value>) -> Catalog {
        Catalog {
            records: serde_json::from_value(json!(records)).unwrap(),
            accounts: serde_json::from_value(json!([
                {"id":"one","provider":"e2b","identity":"Work"},
                {"id":"two","provider":"e2b","label":"Personal"}
            ]))
            .unwrap(),
        }
    }

    #[test]
    fn a_sandbox_must_still_be_running_on_the_expected_device_and_support_server_updates() {
        let mut data = record("a", "one");
        data["machineId"] = json!("cloud:device-a");
        let resolve = |value| catalog(vec![value]).resolve("a", Some("device-a"), Some(&origin()));
        let host = resolve(data.clone()).unwrap().unwrap();
        assert!(host.matches_device(Some("device-a")));
        assert!(!host.matches_device(Some("replacement")));
        for (field, value) in [
            ("power", "paused"),
            ("power", "waking"),
            ("state", "bootstrapping"),
        ] {
            let mut inactive = data.clone();
            inactive[field] = json!(value);
            assert_eq!(resolve(inactive).err(), Some(Exclusion::Inactive));
        }
        for (field, value) in [
            ("machineId", json!("other")),
            ("provider", json!("tart")),
            ("runner", json!({})),
        ] {
            let mut unavailable = data.clone();
            unavailable[field] = value;
            assert!(matches!(
                resolve(unavailable),
                Err(Exclusion::Unavailable(_))
            ));
        }
        assert!(
            Catalog::default()
                .resolve("a", Some("device-a"), Some(&origin()))
                .is_err()
        );
    }

    #[test]
    fn provider_updates_count_once_per_account_and_target_only_outdated_servers() {
        let catalog = catalog(vec![
            record("a", "one"),
            record("b", "one"),
            record("c", "two"),
        ]);
        let client = Client::new("http://localhost:0", None).unwrap();
        let routes = UpdateRoutes::default();
        let mut peers = vec![("current".into(), client.clone())];
        for (index, id) in ["a", "b", "c"].into_iter().enumerate() {
            let peer = Client::new(&format!("http://127.0.0.{}:0", index + 1), None).unwrap();
            peers.push((id.into(), peer));
        }
        routes.replace(peers);
        let scope = routes.scope(&client).unwrap();
        let mut machines = vec![];
        for peer in scope.peers.into_iter().filter(|p| p.id != "current") {
            let sandbox = catalog.resolve(&peer.id, None, Some(&origin())).unwrap();
            let updated = peer.id == "b";
            let host = Host {
                source: scope.source.clone(),
                name: peer.id.clone(),
                peer,
                sandbox,
            };
            let mut state = State {
                run: Some(
                    serde_json::from_value(json!({
                        "state":"idle", "harnessIds":[], "pausing":0, "startedAt":"start"
                    }))
                    .unwrap(),
                ),
                ..State::default()
            };
            let current = if updated { "2" } else { "1" };
            let server: api::Server = serde_json::from_value(json!({
                "currentVersion":current, "latestVersion":"2", "channel":"stable", "updateAvailable":!updated
            })).unwrap();
            server.apply(&mut state, None);
            machines.push(Machine { host, state });
        }
        let mut updates = Updates::group(machines, vec![]);
        assert!(updates.machines.is_empty());
        assert_eq!(updates.update_count(), Some(2));
        assert_eq!(updates.sandboxes.len(), 2);
        let work = updates
            .sandboxes
            .iter_mut()
            .find(|group| group.title == "E2B · Work")
            .unwrap();
        assert_eq!(work.status().1, "2 running · 1 to update");
        let mut jobs = work.machines.iter().filter_map(Job::all);
        let job = jobs.next().unwrap();
        assert!(jobs.next().is_none());
        let Some(Call::Post(path, body)) = job.request(&work.machines[0].state) else {
            panic!("Expected a server update")
        };
        assert_eq!(path, "/v1/update/apply?channel=stable");
        assert_eq!(body, json!({}));
        work.machines[1]
            .state
            .server
            .as_mut()
            .unwrap()
            .version
            .update_available = true;
        assert_eq!(work.status().1, "2 running · 2 available");
        work.machines[1].state.server = None;
        work.machines[1].state.notices.push("Unavailable".into());
        assert_eq!(work.status().0, Phase::Idle);
        assert_eq!(work.status().1, "2 running · Couldn’t check all versions");
        work.machines[0].state.server.as_mut().unwrap().phase = Phase::Failed("Disk full".into());
        assert_eq!(work.status().1, "a failed to update");
        assert_eq!(work.status().0.failure(), Some("a · Disk full"));
        assert_eq!(updates.update_count(), Some(2));
    }
}
