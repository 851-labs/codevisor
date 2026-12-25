use super::*;
use desktop_core::ConnectionId;

const OFFLINE: &str = "The connection changed. Reopen the skill on the original machine.";

#[derive(Clone)]
struct Target {
    path: String,
    title: String,
    connection: ConnectionId,
}

impl Target {
    fn matches(&self, pane: &SettingsPane) -> bool {
        pane.client()
            .is_some_and(|client| client.connection_id() == self.connection)
    }
}

pub(super) fn open(skill: &Skill) -> Action {
    let path = skill.path();
    let name = skill.name.clone();
    Action::with_client(move |pane, client, cx| {
        let target = Target {
            path: path.clone(),
            title: name.clone(),
            connection: client.connection_id(),
        };
        let source = path.clone();
        pane.run(
            cx,
            async move {
                client.verify_connection().await?;
                client.get::<Content>(&source).await
            },
            move |pane, document, cx| {
                if target.matches(pane) {
                    pane.edit(editor(target, document.content, None), cx);
                }
            },
        );
    })
}

fn editor(target: Target, original: String, draft: Option<String>) -> Form {
    let conflict = draft.is_some();
    let (title, submit, note) = if conflict {
        (
            "Skill Changed",
            "Save My Version",
            format!(
                "“{}” changed on this machine. Review the current version before replacing it with your edits.",
                target.title
            ),
        )
    } else {
        ("Edit Skill", "Save", target.title.clone())
    };
    let baseline = original.clone();
    let mut form = Form::new(title, submit, move |values| {
        Ok(save(
            target.clone(),
            baseline.clone(),
            values.raw("content").to_owned(),
        ))
    })
    .note(note);
    if conflict {
        form = form.field(
            Field::new("current", "Current version")
                .preview_area(116.)
                .initial(original.clone()),
        );
    }
    form.field(
        Field::new("content", if conflict { "Your edits" } else { "SKILL.md" })
            .area(if conflict { 150. } else { 300. })
            .initial(draft.unwrap_or_else(|| original.clone()))
            .help("Include name and description in the YAML front matter."),
    )
    .primary(move |values| {
        let content = values.raw("content");
        (!content.trim().is_empty() && content != original).then(|| submit.into())
    })
}

#[derive(Debug, PartialEq, Eq)]
enum Decision {
    Save,
    AlreadySaved,
    Review,
}

fn decide(original: &str, current: &str, proposed: &str) -> Decision {
    if proposed == current {
        Decision::AlreadySaved
    } else if original == current {
        Decision::Save
    } else {
        Decision::Review
    }
}

enum Saved {
    Done(Skills),
    Conflict { current: String, draft: String },
}

async fn update(client: &Client, path: &str, original: &str, draft: String) -> Result<Saved> {
    client.verify_connection().await?;
    let current = client.get::<Content>(path).await?.content;
    match decide(original, &current, &draft) {
        Decision::AlreadySaved => Ok(Saved::Done(client.get("/v1/skills").await?)),
        Decision::Review => Ok(Saved::Conflict { current, draft }),
        Decision::Save => Ok(Saved::Done(
            update_request(path, &draft).send(client).await?,
        )),
    }
}

fn save(target: Target, original: String, draft: String) -> Action {
    Action::with_client(move |pane, client, cx| {
        if !target.matches(pane) {
            pane.error = Some(OFFLINE.into());
            return;
        }
        let (target, original, draft) = (target.clone(), original.clone(), draft.clone());
        let path = target.path.clone();
        pane.run(
            cx,
            async move {
                let result = update(&client, &path, &original, draft).await;
                Ok(result.map_err(|e| edit_error(&e)))
            },
            move |pane, result, cx| {
                if !target.matches(pane) {
                    return;
                }
                match result {
                    Ok(Saved::Done(updated)) => show_saved(pane, updated, false, cx),
                    Ok(Saved::Conflict { current, draft }) => {
                        pane.edit(editor(target, current, Some(draft)), cx)
                    }
                    Err(message) => pane.error = Some(message),
                }
            },
        );
    })
}

#[derive(Clone, PartialEq, Eq)]
struct Removal {
    revision: sync::Revision,
    content: String,
}

async fn snapshot(client: &Client, path: &str, key: &str) -> Result<Removal> {
    client.verify_connection().await?;
    let (document, revision) =
        tokio::try_join!(client.get::<Content>(path), sync::revision(client, key))?;
    Ok(Removal {
        revision,
        content: document.content,
    })
}

pub(super) fn remove(skill: &Skill) -> Action {
    let name = skill.name.clone();
    let directory = skill.directory_name.clone();
    let path = skill.path();
    Action::with_client(move |pane, client, cx| {
        let target = Target {
            path: path.clone(),
            title: name.clone(),
            connection: client.connection_id(),
        };
        let key = directory.clone();
        let (path, source) = (path.clone(), key.clone());
        pane.run(cx, async move { snapshot(&client,&path,&source).await },move |pane,observed,cx| {
            if !target.matches(pane){return}
            let title=format!("Remove “{}”?",target.title);
            let detail=format!("This removes the folder “{key}”, including SKILL.md and supporting files. The removal can sync to your other machines.");
            delete(target,key,observed).confirm(title,detail,"Remove Skill").invoke(pane,cx);
        });
    })
}

fn delete(target: Target, key: String, observed: Removal) -> Action {
    Action::with_client(move |pane, client, cx| {
        if !target.matches(pane) {
            pane.error = Some(OFFLINE.into());
            return;
        }
        let (target, key, observed) = (target.clone(), key.clone(), observed.clone());
        let path = target.path.clone();
        pane.run(
            cx,
            async move {
                if snapshot(&client, &path, &key).await? != observed {
                    return Ok(None);
                }
                Ok(Some(client.delete::<Skills>(&path).await?))
            },
            move |pane, updated, cx| {
                if !target.matches(pane) {
                    return;
                }
                if let Some(skills) = updated {
                    show_saved(pane, skills, false, cx);
                } else {
                    pane.reload(cx);
                    pane.error =
                        Some("This skill changed. Review it again before removing it.".into());
                }
            },
        );
    })
}

#[cfg(test)]
mod tests {
    use super::{Decision, decide};
    #[test]
    fn only_the_exact_version_seen_can_be_replaced() {
        assert_eq!(decide("a", "b", "mine"), Decision::Review);
        assert_eq!(decide("b", "c", "mine"), Decision::Review);
        assert_eq!(decide("c", "c", "mine"), Decision::Save);
        assert_eq!(decide("a", "a\n", "mine"), Decision::Review);
    }
    #[test]
    fn a_lost_reply_does_not_rewrite_the_same_document() {
        assert_eq!(decide("a", "mine", "mine"), Decision::AlreadySaved);
    }
}
