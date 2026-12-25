mod live;
mod plan;
#[cfg(test)]
mod tests;
mod transfer;

use super::*;
use crate::routes::{Host, Roster};
pub(super) use live::controls;
use plan::Change;
use transfer::{Outcome, Pair, Review};

const UNAVAILABLE: &str = "Connect both machines and review the skill lists again.";

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Revision(Option<plan::Entry>);

pub(super) async fn revision(client: &Client, key: &str) -> Result<Revision> {
    let document = client.get::<plan::Document>(transfer::LEDGER).await;
    match document {
        Ok(doc) => Ok(Revision(doc.revision(key)?)),
        Err(e)
            if e.downcast_ref::<desktop_core::ServerError>()
                .is_some_and(|e| e.status.as_u16() == 404) =>
        {
            Ok(Revision(None))
        }
        Err(error) => Err(error),
    }
}

pub(super) fn choose() -> Action {
    Action::with_client(|pane, client, cx| {
        let Some(source) = pane.current_host() else {
            pane.error = Some(UNAVAILABLE.into());
            return;
        };
        let host = source.clone();
        pane.run(
            cx,
            async move { host.roster().await },
            move |pane, roster: Roster, cx| {
                if pane.current_host().as_ref() != Some(&source) {
                    pane.error = Some(UNAVAILABLE.into());
                    return;
                }
                let mut peers = roster.hosts(&pane.harness_routes, &client);
                let Some(home) = peers.extract_if(.., |h| h.current()).next() else {
                    pane.error = Some(UNAVAILABLE.into());
                    return;
                };
                peers.retain(|host| live::eligible(host, cx));
                match peers.len() {
                    0 => pane.error = Some(UNAVAILABLE.into()),
                    1 => preview(Pair([home, peers.remove(0)])).invoke(pane, cx),
                    _ => pane.edit(picker(home, peers), cx),
                }
            },
        );
    })
}

fn picker(home: Host, peers: Vec<Host>) -> Form {
    let choices = peers
        .iter()
        .map(|p| (p.id.clone(), label(p, &peers)))
        .collect();
    let selected = peers[0].id.clone();
    let name = home.name.clone();
    Form::new("Sync Skills", "Review Changes", move |v| {
        let Some(peer) = peers.iter().find(|p| p.id == v.raw("machine")) else {
            anyhow::bail!(UNAVAILABLE)
        };
        Ok(preview(Pair([home.clone(), peer.clone()])))
    })
    .note(format!(
        "Choose a connected machine to compare with {name}."
    ))
    .field(
        Field::new("machine", "Sync with")
            .choice(choices)
            .initial(selected),
    )
}

fn label(host: &Host, hosts: &[Host]) -> String {
    if hosts
        .iter()
        .any(|h| h.id != host.id && h.name.eq_ignore_ascii_case(&host.name))
    {
        format!("{} ({})", host.name, host.id)
    } else {
        host.name.clone()
    }
}

fn preview(pair: Pair) -> Action {
    Action::with_client(move |pane, client, cx| {
        if !pair.available(&client) {
            pane.error = Some(UNAVAILABLE.into());
            return;
        }
        let Some(pair) = live::authorized(&pair, cx) else {
            pane.error = Some(UNAVAILABLE.into());
            return;
        };
        pane.run(
            cx,
            async move { Ok(pair.review().await.ok()) },
            move |pane, review, cx| {
                if let Some(review) = review.filter(|r| r.pair.available(&client)) {
                    pane.edit(form(review), cx);
                } else {
                    pane.error = Some(
                        "Couldn’t compare skills. Check both connections and the skill folder names."
                            .into(),
                    );
                }
            },
        );
    })
}

fn form(review: Review) -> Form {
    let hosts = &review.pair.0;
    let names = [label(&hosts[0], hosts), label(&hosts[1], hosts)];
    let changes = [review.plan.changes(0), review.plan.changes(1)];
    let mut fields = Vec::new();
    let mut removes = false;
    for (side, items) in changes.into_iter().enumerate() {
        for (key, change) in items {
            let caption = match change {
                Change::Install => "Install",
                Change::Update => "Update",
                Change::Repair => "Restore files",
                Change::Remove => "Remove",
                Change::Publish => "Check local files",
            };
            removes |= change == Change::Remove;
            fields.push(
                Field::new(format!("change-{}", fields.len()), key)
                    .help(names[side].clone())
                    .info(caption),
            );
        }
    }
    let checking = review.plan.needs_publication();
    let (button, hint) = if checking {
        (
            "Check Files",
            "Some local skills have no sync record yet. Check files on both machines, then review the updated lists before sharing.",
        )
    } else if fields.is_empty() {
        (
            "Check Files",
            "The lists match. Check both machines for missing skill files and sync their revision history.",
        )
    } else {
        (
            "Sync Skills",
            "The latest version of each skill wins, including removals. This syncs the entire skill folder and its supporting files.",
        )
    };
    let note = format!(
        "{} ↔ {}\n\n{hint} Only sync skills you trust. They can instruct agents to run commands.",
        names[0], names[1]
    );
    let review = Rc::new(review);
    let label = move |values: &Values| {
        if values.checked("keep") {
            "Start Sync"
        } else {
            button
        }
    };
    let mut form = Form::new("Review Skill Sync", button, move |values| {
        let apply = apply(review.clone(), values.checked("keep"));
        if removes {
            Ok(apply.confirm(
                "Sync skill removals?",
                "This removes the listed folders and their supporting files on the indicated machines.",
                label(values),
            ))
        } else {
            Ok(apply)
        }
    })
    .note(note)
    .primary(move |values| Some(label(values).into()));
    for field in fields {
        form = form.field(field);
    }
    if checking {
        return form;
    }
    form.field(
        Field::new("keep", "Keep skills in sync while connected")
            .toggle(false)
            .help("Automatically share new folders, edits and removals."),
    )
}

fn apply(review: Rc<Review>, keep: bool) -> Action {
    Action::with_client(move |pane, client, cx| {
        if !review.pair.available(&client) || !review.pair.0.iter().all(|h| live::eligible(h, cx)) {
            pane.error = Some(UNAVAILABLE.into());
            return;
        }
        let request = review.as_ref().clone();
        let pair = review.pair.clone();
        pane.run(
            cx,
            async move { Ok(request.apply().await.ok()) },
            move |pane, result, cx| {
                let completed = matches!(result, Some(Outcome::Complete));
                if completed {
                    live::reviewed(&pair, cx);
                }
                finish(pane, result, cx);
                if completed && keep && !live::start(&pair, cx) {
                    pane.message = None;
                    pane.error = Some(
                        "Skills synced once. The connection changed before automatic sync started."
                            .into(),
                    );
                }
            },
        )
    })
}

fn finish(pane: &mut SettingsPane, result: Option<Outcome>, cx: &mut Context<SettingsPane>) {
    pane.saved(cx);
    let message = match result {
        Some(Outcome::Complete) => {
            pane.message = Some("Skills are up to date on both machines.".into());
            return;
        }
        Some(Outcome::Changed) => "The skill lists changed. Review them again before syncing.",
        Some(Outcome::Missing) => {
            "Some files are missing. Sync with a machine that has a complete copy."
        }
        None => {
            "Sync stopped. Some changes may have applied. Check both machines and review again."
        }
    };
    pane.error = Some(message.into());
}
