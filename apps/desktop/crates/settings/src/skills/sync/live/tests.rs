use super::{Link, Links, MachineRoutes, Pair, Roster, State};
use crate::{Client, CloudSession};
use anyhow::Result;
use gpui::Task;
use serde_json::json;
use tokio::sync::mpsc;

fn session() -> Result<CloudSession> {
    CloudSession::new("https://example.test", "fixture")
}

fn peers() -> Result<Vec<(String, Client)>> {
    Ok(vec![
        ("home".into(), Client::new("http://127.0.0.1:4321", None)?),
        (
            "away".into(),
            Client::remote("http://127.0.0.1:4322", "fixture".into())?,
        ),
    ])
}

fn pair(routes: &MachineRoutes, client: &Client) -> Result<Pair> {
    let roster: Roster = serde_json::from_value(json!({"machines":[
        {"id":"home","name":"Home","isCurrent":true,"online":true},
        {"id":"away","name":"Away","isCurrent":false,"online":true}
    ]}))?;
    Ok(Pair(roster.hosts(routes, client).try_into().unwrap()))
}

fn register(links: &mut Links, pair: Pair) -> mpsc::Receiver<()> {
    let (signal, rx) = mpsc::channel(1);
    links.active.push(Link {
        pair,
        signal,
        state: State::Ready,
        _worker: Task::ready(()),
    });
    rx
}

#[test]
fn retained_routes_end_on_account_change_even_with_the_same_cloud_identity() -> Result<()> {
    let mut links = Links::default();
    let login = session()?;
    let clients = peers()?;
    let home = &clients[0].1;
    links.replace(&login, clients.clone());
    let lease = pair(&links.routes, home)?;
    let rx = register(&mut links, lease.clone());
    assert!(lease.available(home));
    links.replace(&login.clone(), clients.clone());
    assert!(!rx.is_closed());
    links.replace(&session()?, clients.clone());
    assert!(rx.is_closed());
    assert!(!lease.available(home));
    assert!(links.retain(&lease).is_none());
    Ok(())
}

#[test]
fn closing_settings_keeps_only_the_approved_pair_and_never_follows_a_new_connection() -> Result<()>
{
    let clients = peers()?;
    let home = &clients[0].1;
    let login = session()?;
    let mut links = Links::default();
    links.replace(&login, clients.clone());
    let mut panel = MachineRoutes::default();
    panel.replace(clients.clone());
    let reviewed = pair(&panel, home)?;
    let approved = links.retain(&reviewed).unwrap();
    drop(panel);
    assert!(!reviewed.available(home));
    assert!(approved.available(home));
    let mut rx = register(&mut links, approved.clone());
    assert!(links.retain(&approved).is_none());
    for (_, client) in &clients {
        let link = links.for_client(client.connection_id()).unwrap();
        let _ = link.signal.try_send(());
    }
    assert!(rx.try_recv().is_ok());
    assert!(rx.try_recv().is_err());
    let mut next = clients.clone();
    next[1] = peers()?.remove(1);
    assert!(links.for_client(next[1].1.connection_id()).is_none());
    links.replace(&login, next);
    assert!(rx.is_closed());
    assert!(!approved.available(home));
    assert!(links.active.is_empty());
    Ok(())
}

#[test]
fn a_replaced_or_missing_peer_cannot_be_enrolled_after_review() -> Result<()> {
    let mut panel = MachineRoutes::default();
    let clients = peers()?;
    panel.replace(clients.clone());
    let old = pair(&panel, &clients[0].1)?;
    let mut links = Links::default();
    let login = session()?;
    links.replace(&login, peers()?);
    assert!(links.retain(&old).is_none());
    links.replace(&login, clients.clone());
    let approved = links.retain(&old).unwrap();
    let rx = register(&mut links, approved);
    links.replace(&login, clients[0..1].to_vec());
    assert!(rx.is_closed());
    assert!(links.retain(&old).is_none());
    Ok(())
}

#[test]
fn an_interrupted_pair_explains_why_it_stopped_without_granting_access_on_reconnect() -> Result<()>
{
    let mut links = Links::default();
    let login = session()?;
    let clients = peers()?;
    links.replace(&login, clients.clone());
    let linked = pair(&links.routes, &clients[0].1)?;
    let rx = register(&mut links, linked);
    links.replace(&login, clients[..1].to_vec());
    assert!(rx.is_closed());
    assert!(links.interrupted(&clients[0].1));
    let returned = peers()?;
    links.replace(&login, returned.clone());
    assert!(links.interrupted(&returned[1].1));
    assert!(links.active.is_empty());
    let reviewed = pair(&links.routes, &returned[0].1)?;
    links.reviewed(&reviewed);
    assert!(!links.interrupted(&returned[1].1));
    let _rx = register(&mut links, reviewed);
    links.replace(&login, vec![]);
    links.replace(&session()?, returned.clone());
    assert!(!links.interrupted(&returned[0].1));
    Ok(())
}
