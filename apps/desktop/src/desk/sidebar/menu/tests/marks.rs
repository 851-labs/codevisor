use super::Mark;
use crate::desk::sidebar::activity::{
    ActivityIndex,
    tests::{add_tab, chat, fixture},
};
use desktop_core::{
    Client,
    navigation::{Attention, Navigation, Session},
};

fn client() -> Client {
    Client::new("http://127.0.0.1:3000", None).unwrap()
}

fn session(id: &str) -> Session {
    let mut session = chat(id, "host", "abc", "idle");
    session.latest_attention_sequence = Some(7);
    session
}

fn resolve(host: &Client, nav: &Navigation, guest: Option<(&Client, &Navigation)>) -> Option<Mark> {
    let guest = guest.map(|(client, nav)| (client, ActivityIndex::new(nav)));
    Mark::for_workspace(
        &nav.workspaces[0],
        host,
        &ActivityIndex::new(nav),
        |server, id| {
            let (client, index) = guest.as_ref()?;
            (server == "guest").then_some((*client, index.session(server, id)?))
        },
    )
}

#[test]
fn a_guest_main_chat_keeps_its_connection_even_without_a_session_server_id() {
    let host = client();
    let guest = client();
    let mut nav = fixture();
    nav.workspaces[0].main_session_id = Some("SAME".into());
    nav.sessions.push(session("same"));
    add_tab(&mut nav, "same", Some("guest"));
    let mut remote = Navigation::default();
    let mut chat = session("same");
    chat.server_id = None;
    chat.workspace_id = Some("elsewhere".into());
    chat.has_unread_error = true;
    remote.sessions.push(chat);

    let mark = resolve(&host, &nav, Some((&guest, &remote))).unwrap();
    assert_eq!(mark.connection, guest.connection_id());
    assert_eq!(mark.session, "same");
    assert_eq!(
        mark.attention,
        Attention {
            unread: true,
            sequence: 7
        }
    );
    assert_eq!(resolve(&host, &nav, None), None);

    let replacement = client();
    let current = resolve(&host, &nav, Some((&replacement, &remote))).unwrap();
    assert_ne!(mark, current);
    remote.sessions[0].latest_attention_sequence = Some(8);
    assert_ne!(resolve(&host, &nav, Some((&guest, &remote))).unwrap(), mark);
    remote.sessions[0].latest_attention_sequence = Some(7);
    remote.sessions[0].created_at = "replacement".into();
    assert_ne!(resolve(&host, &nav, Some((&guest, &remote))).unwrap(), mark);
}

#[test]
fn a_stale_or_ambiguous_guest_cannot_redirect_a_mark_to_the_host() {
    let host = client();
    let guest = client();
    let mut nav = fixture();
    nav.workspaces[0].main_session_id = Some("same".into());
    nav.sessions.push(session("same"));
    add_tab(&mut nav, "same", Some("guest"));
    let mut remote = Navigation::default();
    remote.sessions.push(session("same"));
    let mark = |remote: &Navigation| resolve(&host, &nav, Some((&guest, remote)));
    assert_eq!(mark(&remote), None);
    remote.sessions[0].server_id = Some("guest".into());
    remote.sessions[0].is_archived = true;
    assert_eq!(mark(&remote), None);
    remote.sessions[0].is_archived = false;
    assert_eq!(mark(&remote).unwrap().connection, guest.connection_id());
    let mut duplicate = remote.sessions[0].clone();
    duplicate.id = "SAME".into();
    remote.sessions.push(duplicate);
    assert_eq!(mark(&remote), None);
}

#[test]
fn workspace_mark_follows_the_visible_fallback_tab_or_closed_chat() {
    let host = client();
    let mut nav = fixture();
    let mark = |nav: &Navigation| resolve(&host, nav, None).map(|mark| mark.session);
    assert_eq!(mark(&nav), None);
    nav.sessions.extend([session("closed"), session("side")]);
    assert_eq!(mark(&nav).as_deref(), Some("closed"));
    nav.workspaces[0].main_session_id = Some("stale".into());
    add_tab(&mut nav, "missing", None);
    assert_eq!(mark(&nav), None);
    add_tab(&mut nav, "SIDE", None);
    assert_eq!(mark(&nav).as_deref(), Some("side"));
    nav.sessions[1].workspace_id = Some("other".into());
    assert_eq!(mark(&nav), None);
    nav.sessions[1].workspace_id = Some("abc".into());
    nav.sessions.push(session("SIDE"));
    assert_eq!(mark(&nav), None);
}

#[test]
fn a_guest_fallback_uses_the_guests_write_access() {
    let host = client();
    let guest = client();
    let preview = Client::read_only_worktree(3000, 1, "preview".into()).unwrap();
    let mut nav = fixture();
    nav.workspaces[0].main_session_id = Some("missing".into());
    add_tab(&mut nav, "first", Some("guest"));
    add_tab(&mut nav, "second", None);
    nav.sessions.push(session("second"));
    let mut remote = Navigation::default();
    let mut chat = session("first");
    chat.server_id = Some("guest".into());
    remote.sessions.push(chat);

    let mark = resolve(&host, &nav, Some((&guest, &remote))).unwrap();
    assert_eq!(mark.connection, guest.connection_id());
    assert_eq!(mark.session, "first");
    assert_eq!(resolve(&host, &nav, Some((&preview, &remote))), None);
    assert_eq!(resolve(&host, &nav, None).unwrap().session, "second");
}

#[test]
fn an_ineligible_activity_never_exposes_another_chats_mark() {
    let host = client();
    let mut nav = fixture();
    nav.workspaces[0].main_session_id = Some("main".into());
    nav.sessions.extend([session("main"), session("side")]);
    add_tab(&mut nav, "side", None);
    let mark = |nav: &Navigation| resolve(&host, nav, None);
    nav.sessions[0].created_by_agent_id = Some("parent".into());
    nav.sessions[0].created_by_agent_machine_id = Some("host".into());
    assert_eq!(mark(&nav), None);
    nav.sessions[0].is_detached = true;
    assert_eq!(mark(&nav).unwrap().session, "main");
    nav.sessions[0].latest_attention_sequence = None;
    assert_eq!(mark(&nav), None);
}
