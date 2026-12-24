use super::{Content, Desk, document, model, pane_endpoint};
use desktop_core::navigation::Pane;
use desktop_inspector::FilePane;
use desktop_ui::run_in;
use futures_util::{StreamExt, stream};
use gpui::{Context, Window};
use serde_json::json;

impl Desk {
    pub(super) fn rename_documents(
        &mut self,
        ws: &str,
        from: &str,
        to: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(workspace) = self.nav.workspace(ws).filter(|ws| !ws.is_archived) else {
            return false;
        };
        if self.state.recent_files.rename(from, to) {
            self.save(cx);
        }
        let mut writes = Vec::new();
        for pane in self.nav.panes_for(ws) {
            let Some(path) = document(pane) else { continue };
            let root = self
                .nav
                .directory(workspace, Some(pane))
                .unwrap_or_default();
            let full = FilePane::resolve_path(root, path);
            let Some(next) = FilePane::renamed_path(&full, from, to) else {
                continue;
            };
            if let Some(Content::File(source, view)) = self.views.get_mut(&pane.id) {
                let followed = view.update(cx, |file, cx| file.follow_rename(from, to, w, cx));
                if followed.is_none() && full != root {
                    self.notice = Some(
                        "Another editor has the renamed file open. Check both tabs before saving."
                            .into(),
                    );
                    continue;
                }
                if followed.is_some() {
                    source.resource_id = Some(next.clone());
                    source.title = FilePane::file_name(&next);
                }
            }
            if let Some(preview) = self
                .state
                .previews
                .get_mut(ws)
                .filter(|p| p.pane == pane.id)
            {
                preview.path = next.clone();
            }
            writes.push((pane.clone(), next));
        }
        if writes.is_empty() {
            return false;
        }
        if self.client.is_runner() {
            let mut failed = false;
            for (before, next) in writes {
                let updated = self.write_runner_file(ws, &before.id, &next, Some(&before));
                failed |= !updated
                    .is_some_and(|pane| model::apply_write(&mut self.nav, Some(&before), pane));
            }
            self.finish_rename(failed, w, cx);
            return false;
        }
        let client = self.client.clone();
        let workspace = ws.to_string();
        run_in(
            w,
            cx,
            async move {
                let responses = stream::iter(writes)
                    .map(|(pane, next)| {
                        let client = client.clone();
                        async move {
                            let url = pane_endpoint(&pane.workspace_id, &pane.id);
                            let body =
                                json!({"title": FilePane::file_name(&next), "resourceId": next});
                            let result = client.patch::<Pane>(&url, &body).await;
                            (pane, next, result)
                        }
                    })
                    .buffer_unordered(4)
                    .collect::<Vec<_>>()
                    .await;
                Ok(responses)
            },
            move |desk, result, w, cx| {
                let mut failed = result.is_err();
                for (before, next, reply) in result.unwrap_or_default() {
                    let applied = reply.is_ok_and(|pane| {
                        pane.id == before.id
                            && pane.workspace_id == workspace
                            && document(&pane) == Some(next.as_str())
                            && model::apply_write(&mut desk.nav, Some(&before), pane)
                    });
                    failed |= !applied;
                }
                desk.finish_rename(failed, w, cx);
                desk.documents.finish(&workspace);
                desk.next_file(&workspace, w, cx);
            },
        )
        .detach();
        true
    }

    fn finish_rename(&mut self, failed: bool, w: &mut Window, cx: &mut Context<Self>) {
        if failed {
            self.notice = Some(
                "File renamed, but some tabs could not be updated. Reopen it from Files.".into(),
            );
            self.refresh();
        }
        self.reconcile(w, cx);
        self.show(false, w, cx);
        self.save(cx);
    }
}
