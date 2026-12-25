use super::*;
use api::Health;
use status::{Pause, Pending, Run, Step, Subject};
use std::time::Instant;

#[derive(Clone)]
pub(super) struct Job {
    host: Host,
    items: Vec<Component>,
    runner: Option<runner::Route>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Receipt {
    Run { run: Run, server: Option<Accepted> },
    Single(Accepted),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Accepted {
    accepted: bool,
    target_version: Option<String>,
    target_build_number: Option<u64>,
}

const STALE: &str = "The machine or update changed. Check again before updating.";

impl Job {
    pub fn all(machine: &Machine) -> Option<Self> {
        if !machine.state.can_install() {
            return None;
        }
        let items: Vec<_> = machine
            .state
            .components()
            .filter(|item| item.available() && item.version.notes.is_none())
            .cloned()
            .collect();
        (!items.is_empty()).then(|| Self {
            host: machine.host.clone(),
            items,
            runner: machine.state.runner.clone(),
        })
    }

    fn single(host: &Host, item: &Component) -> Self {
        Self {
            host: host.clone(),
            items: vec![item.clone()],
            runner: None,
        }
    }

    fn channel(&self) -> Option<Channel> {
        self.items.iter().find_map(|item| match item.subject {
            Subject::Server(channel) => Some(channel),
            Subject::Harness(_) => None,
        })
    }

    fn harness_ids(&self) -> impl Iterator<Item = &str> {
        self.items.iter().filter_map(|item| match &item.subject {
            Subject::Harness(id) => Some(id.as_str()),
            Subject::Server(_) => None,
        })
    }

    pub fn request(&self, current: &State) -> Option<Call> {
        if self.runner.is_some() || current.runner.is_some() || self.host.peer.is_runner() {
            return None;
        }
        let unchanged = self.items.iter().all(|selected| {
            current
                .components()
                .any(|item| item.matches_review(selected))
        });
        if !current.can_install() || !unchanged {
            return None;
        }
        let ids: Vec<_> = self.harness_ids().collect();
        match (ids.as_slice(), self.channel()) {
            ([], None) => None,
            ([], Some(channel)) => Some(Call::Post(
                format!("/v1/update/apply?channel={}", channel.name()),
                json!({}),
            )),
            ([id], None) => Some(Call::Post(
                format!("/v1/harnesses/{}/update", segment(id)),
                json!({}),
            )),
            (_, channel) => {
                let mut body = json!({"harnessIds": ids});
                if let Some(channel) = channel {
                    body["serverChannel"] = json!(channel.name());
                }
                Some(Call::Post(api::RUN.into(), body))
            }
        }
    }

    fn description(&self) -> String {
        let changes = self
            .items
            .iter()
            .map(|item| format!("{} · {}", item.title, item.version.detail()))
            .collect::<Vec<_>>()
            .join("\n");
        if self.runner.is_some() {
            format!("{} · {}\n{changes}", self.host.name, self.host.peer.id)
        } else {
            format!("{}\n{changes}", self.host.name)
        }
    }

    async fn start(&self, channel: Channel) -> Result<(), String> {
        if let Some(route) = &self.runner {
            let [selected] = self.items.as_slice() else {
                return Err(STALE.into());
            };
            return route
                .start(&self.host, selected, channel)
                .await
                .map_err(String::from);
        }
        let client = self.host.recheck().await.map_err(|_| STALE)?;
        let current = api::read(&client, channel, Some(&self.host), false).await;
        let request = self.request(&current).ok_or(STALE)?;
        let client = self.host.ready_client(self.channel().is_some()).await?;
        let receipt = request
            .send::<Receipt>(&client)
            .await
            .map_err(|e| action::failure(&e, "start the update"))?;
        self.accept(receipt, current.last_apply)
    }

    fn accept(&self, receipt: Receipt, previous_report: Option<String>) -> Result<(), String> {
        let (accepted, skipped) = match receipt {
            Receipt::Run { run, server } => {
                let skipped = self
                    .harness_ids()
                    .any(|id| !run.harness_ids.iter().any(|h| h == id));
                (server, skipped)
            }
            Receipt::Single(started) => (Some(started), false),
        };
        if self.channel().is_some() {
            let accepted = accepted
                .filter(|a| a.accepted)
                .ok_or("The server didn’t start the update. Check again.")?;
            let version = accepted
                .target_version
                .ok_or("The server didn’t report the target version.")?;
            self.host.peer.track(Some(Pending {
                host: self.host.clone(),
                version,
                build: accepted.target_build_number,
                previous_report,
                started: Instant::now(),
            }));
        } else if accepted.is_some_and(|a| !a.accepted) {
            return Err("The harness update wasn’t accepted. Check again.".into());
        }
        if skipped {
            return Err(
                "Some harness updates didn’t start. Check their status and try again.".into(),
            );
        }
        Ok(())
    }
}

impl Host {
    pub(super) async fn ready_client(&self, server: bool) -> Result<Client, String> {
        let client = self.recheck().await.map_err(|_| STALE)?;
        let (run, independent) = tokio::join!(client.get::<Run>(api::RUN), async {
            !server
                || client
                    .get::<Health>("/v1/health")
                    .await
                    .is_ok_and(|h| h.standalone())
        });
        if !independent {
            return Err("Couldn’t verify that this server updates independently.".into());
        }
        if !run.is_ok_and(|r| r.state == Step::Idle) {
            return Err("Couldn’t confirm that the machine is ready for an update.".into());
        }
        self.client().map_err(|_| STALE.into())
    }
}

pub(super) fn check() -> Action {
    Action::new(|pane, cx| {
        let Some(client) = pane.machine.as_ref().map(|m| m.client.clone()) else {
            return;
        };
        if pane.loading.is_some() || pane.current_tab() != SettingsTab::Updates {
            return;
        }
        pane.error = None;
        pane.message = None;
        pane.poll = None;
        pane.update_routes.last_failures.clear();
        let alpha = pane.preferences.alpha_updates_enabled;
        let routes = pane.update_routes.clone();
        pane.loading = Some(desktop_ui::run(
            cx,
            async move { load_with_routes(&client, alpha, true, &routes).await },
            |pane, result, cx| {
                pane.loading = None;
                match result {
                    Ok(screen) => pane.display(screen, cx),
                    Err(error) => pane.error = Some(action::failure(&error, "check for updates")),
                }
            },
        ));
    })
}

pub(super) fn from_harness(id: &str, title: &str) -> Action {
    let id = id.to_owned();
    let title = title.to_owned();
    Action::with_client(move |pane, client, cx| {
        let Ok(scope) = pane.update_routes.scope(&client) else {
            pane.show(SettingsTab::Updates, cx);
            return;
        };
        let channel = Channel::from(pane.preferences.alpha_updates_enabled);
        let subject = Subject::Harness(id.clone());
        let title = title.clone();
        pane.run(
            cx,
            async move {
                let directory = scope.directory().await?;
                let host = directory.target(&scope.source).await.verified()?;
                anyhow::ensure!(
                    host.sandbox.is_none(),
                    "Sandbox harness updates are unavailable"
                );
                Ok(api::load(host, channel, false).await)
            },
            move |pane, machine, cx| {
                let item = machine
                    .state
                    .harnesses
                    .iter()
                    .find(|h| h.subject == subject && h.title == title && h.available());
                if let Some(item) = item
                    && machine.state.can_install()
                    && machine.host.client().is_ok()
                {
                    single(&machine.host, item).invoke(pane, cx);
                } else {
                    pane.reload(cx);
                    pane.error = Some(STALE.into());
                }
            },
        );
    })
}

pub(super) fn single(host: &Host, item: &Component) -> Action {
    let target = item
        .version
        .latest_version
        .as_deref()
        .unwrap_or("the latest version");
    let title = format!("Update {} to {target} on {}?", item.title, host.name);
    let mut detail = item.version.notes.clone().unwrap_or_default();
    if !detail.is_empty() {
        detail.push_str("\n\n");
    }
    detail.push_str(match item.subject {
        Subject::Server(_) => "Chats may pause while the server restarts.",
        Subject::Harness(_) => "Running chats may pause while the update installs.",
    });
    start(vec![Job::single(host, item)]).review(title, detail, "Update")
}

pub(super) fn batch(mut jobs: Vec<Job>, sandbox: Option<&str>) -> Action {
    jobs.sort_by_key(|job| job.host.current());
    let (title, submit) = match sandbox {
        Some(name) => (format!("Update {name} sandboxes?"), "Update"),
        None => ("Install all eligible updates?".into(), "Update All"),
    };
    let changes = jobs
        .iter()
        .map(Job::description)
        .collect::<Vec<_>>()
        .join("\n\n");
    let warning = if jobs.iter().any(|job| job.runner.is_some()) {
        "Cloud runners will restart. Busy runners may need another attempt after their chats finish. Other updates may pause chats."
    } else {
        "Chats may pause and updated servers will restart."
    };
    let detail = format!("{changes}\n\n{warning}");
    start(jobs).review(title, detail, submit)
}

fn start(jobs: Vec<Job>) -> Action {
    Action::new(move |pane, cx| {
        let jobs = jobs.clone();
        let access = pane.update_routes.cloud.clone();
        let channel = Channel::from(pane.preferences.alpha_updates_enabled);
        pane.run(
            cx,
            async move {
                let mut problems = vec![];
                for job in jobs {
                    if let Err(error) = job.start(channel).await {
                        problems.push(format!("{} · {error}", job.host.name));
                    }
                }
                Ok(problems)
            },
            move |pane, problems, cx| {
                if pane.update_routes.cloud.same(&access) {
                    finish(pane, problems, cx);
                } else {
                    pane.reload(cx);
                }
            },
        );
    })
}

pub(super) fn cancel(host: &Host, pause: &Pause) -> Action {
    let host = host.clone();
    let pause = pause.clone();
    Action::new(move |pane, cx| {
        let host = host.clone();
        let pause = pause.clone();
        pane.run(
            cx,
            async move {
                let result = cancel_pause(&host, pause).await;
                Ok(result.err().into_iter().collect::<Vec<_>>())
            },
            finish,
        );
    })
}

async fn cancel_pause(host: &Host, pause: Pause) -> Result<(), String> {
    let client = host.recheck().await.map_err(|_| STALE)?;
    let run = client.get::<Run>(api::RUN).await.map_err(|_| STALE)?;
    if run.state != Step::Pausing || api::pause(&client, &run).await != Some(pause) {
        return Err("The update is no longer pausing those chats.".into());
    }
    host.client()
        .map_err(|_| STALE)?
        .delete::<Run>(api::RUN)
        .await
        .map_err(|e| action::failure(&e, "cancel the update"))?;
    host.peer.track(None);
    Ok(())
}

fn finish(pane: &mut SettingsPane, problems: Vec<String>, cx: &mut Context<SettingsPane>) {
    if pane.current_tab() == SettingsTab::Updates {
        pane.update_routes.last_failures = problems;
        pane.saved(cx);
        return;
    }
    pane.saved(cx);
    if !problems.is_empty() {
        pane.error = Some(problems.join("\n"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updates::tests::{decode, harness_item, machine, server};
    use status::Phase;

    #[test]
    fn individual_updates_require_the_same_release_notes_and_a_single_path_segment() {
        let (_routes, mut machine) = machine();
        machine
            .state
            .harnesses
            .push(harness_item("tool +?#", Some("New defaults")));
        let job = Job::single(&machine.host, &machine.state.harnesses[0]);
        let Some(Call::Post(path, body)) = job.request(&machine.state) else {
            panic!("Expected a single harness update")
        };
        assert_eq!(path, "/v1/harnesses/tool%20%2B%3F%23/update");
        assert_eq!(body, json!({}));
        machine.state.harnesses[0].version.notes = Some("Different defaults".into());
        assert!(job.request(&machine.state).is_none());
        machine.state.harnesses[0].version.notes = None;
        assert!(job.request(&machine.state).is_none());
    }

    #[test]
    fn a_partial_run_reports_skipped_harnesses_and_still_tracks_the_accepted_server() {
        let (_routes, mut machine) = machine();
        machine.state.harnesses = vec![harness_item("one", None), harness_item("two", None)];
        server().apply(&mut machine.state, None);
        let job = Job::all(&machine).unwrap();
        let response = decode(json!({
            "run":{"state":"pausing","startedAt":"now","harnessIds":["two"],"pausing":1},
            "server":{"accepted":true,"targetVersion":"1.0-alpha.13","targetBuildNumber":13}
        }));
        let error = job.accept(response, Some("old".into())).unwrap_err();
        assert!(error.contains("harness"));
        let pending = machine.host.peer.pending().unwrap();
        assert_eq!(pending.build, Some(13));
        assert_eq!(pending.host.peer.id, machine.host.peer.id);
        let report = |at: &str, build: u64| {
            let status: api::Server = decode(json!({
                "currentVersion":"1.0","currentBuildNumber":build,
                "latestVersion":"1.0-alpha.13","latestBuildNumber":13,
                "updateAvailable":build < 13, "channel":"alpha",
                "lastApply":{"state":"failed","at":at,"message":"Disk full"}
            }));
            status.phase(Some(&pending))
        };
        assert!(report("old", 12).active());
        assert_eq!(report("new", 12).failure(), Some("Disk full"));
        assert_eq!(report("old", 13), Phase::Idle);
    }

    #[test]
    fn a_declined_server_update_does_not_start_restart_tracking() {
        let (_routes, mut machine) = machine();
        server().apply(&mut machine.state, None);
        let job = Job::all(&machine).unwrap();
        let response = decode(json!({"accepted":false, "targetVersion":"1.0"}));
        assert!(job.accept(response, None).is_err());
        assert!(machine.host.peer.pending().is_none());
    }
}
