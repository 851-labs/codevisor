use super::{Job, Loaded, Request, Session};
use crate::{api::Api, tool::Tool};
use anyhow::Result;
use std::sync::Arc;

impl Session {
    pub(super) fn request(&self, api: Api, request: Request) -> Job {
        let conversation = self.bot.is_some();
        let payload = match &request {
            Request::Tool(id, key, revision) | Request::AgentInput(id, key, revision) => self
                .history
                .turns
                .iter()
                .find(|t| t.item.id == *id)
                .and_then(|t| t.blocks.get(key))
                .filter(|block| block.revision == *revision)
                .and_then(|block| match &block.content {
                    crate::model::Content::Tool(tool) => tool.deferred.clone(),
                    _ => None,
                }),
            _ => None,
        };
        Box::pin(async move {
            let response = async {
                Ok(match &request {
                    Request::EarlierActivity(cursor) => {
                        anyhow::ensure!(conversation, "Not a bot conversation");
                        Loaded::Older(super::activity::load(&api, cursor).await?)
                    }
                    Request::Older(cursor) if conversation => {
                        let page = api.conversation(Some(cursor.parse()?)).await?;
                        Loaded::Conversation(api.session.clone(), page)
                    }
                    Request::Older(cursor) => Loaded::Older(api.page(Some(cursor)).await?),
                    Request::Details(id, cursor) => Loaded::Details(api.details(id, cursor).await?),
                    Request::Tool(..) | Request::AgentInput(..) => {
                        let mut value = payload
                            .map(Arc::unwrap_or_clone)
                            .ok_or_else(|| anyhow::anyhow!("Tool changed"))?;
                        api.hydrate(&mut value, matches!(request, Request::AgentInput(..)))
                            .await?;
                        Loaded::Tool(Arc::new(Tool::new(&value)))
                    }
                    Request::Body(resource) => Loaded::Body(
                        api.message_body(resource)
                            .await
                            .map_err(|_| anyhow::anyhow!("Couldn’t load the full message"))?,
                    ),
                    Request::Log(resource) => Loaded::Log(Arc::new(api.log(resource).await?)),
                    Request::Refresh => unreachable!(),
                })
            }
            .await;
            (request, response)
        })
    }

    pub(super) fn finish(&mut self, request: &Request, result: Result<Loaded>) -> Result<()> {
        if let Some(mirror) = &mut self.mirror {
            self.changed |= mirror.finished(request);
        }
        match (request, result?) {
            (Request::Older(cursor), Loaded::Conversation(session, page)) => {
                if let Some(log) = &mut self.bot {
                    self.changed |= log.older(&session, cursor, page)?;
                }
                return Ok(());
            }
            (Request::EarlierActivity(cursor), Loaded::Older(page))
                if self.bot.is_some() && Some(cursor) == self.history.before.as_ref() =>
            {
                super::activity::prepend(&mut self.history, page);
            }
            (Request::Older(cursor), Loaded::Older(page))
                if Some(cursor) == self.history.before.as_ref() =>
            {
                self.history.prepend(page)
            }
            (Request::Details(id, cursor), Loaded::Details(page)) => {
                if let Some(turn) = self.history.turn_mut(id)
                    && turn.earlier.as_ref() == Some(cursor)
                    && page
                        .revision
                        .is_none_or(|revision| revision >= turn.item.revision)
                {
                    turn.details(page)?;
                }
            }
            (Request::Body(resource), Loaded::Body(text)) => {
                if let Some(turn) = self.history.turn_mut(&resource.item_id) {
                    turn.install_body(resource, text);
                }
            }
            (Request::Log(resource), Loaded::Log(logs)) => {
                if let Some(setup) = self
                    .history
                    .setups
                    .iter_mut()
                    .find(|s| s.resource.as_ref() == Some(resource))
                {
                    Arc::make_mut(setup).logs = Some(logs);
                }
            }
            (
                Request::Tool(id, key, revision) | Request::AgentInput(id, key, revision),
                Loaded::Tool(tool),
            ) => {
                if let Some(turn) = self.history.turn_mut(id) {
                    turn.install_tool(key, *revision, tool);
                }
            }
            _ => return Ok(()),
        }
        self.changed = true;
        Ok(())
    }
}
