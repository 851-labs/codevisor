use super::{CHANGED, Host, RepositoryCheckout, RepositoryHost, RepositorySetup, RepositorySheet};
use crate::{catalog, git::api};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Entity, Window};

pub struct RepositoryAccess {
    setup: RepositorySetup,
    failure: api::Check,
}

impl RepositoryAccess {
    pub async fn check(
        source: impl RepositoryHost,
        target: impl RepositoryHost,
        checkouts: Vec<RepositoryCheckout>,
    ) -> Result<Option<Self>> {
        let source = Host::repository(source)?;
        let target = Host::repository(target)?;
        target.route.verified().await?;
        source.route.verify_transfer_to(&target.route).await?;
        for checkout in checkouts {
            source.route.checked()?;
            let url = checkout.access_url(source.route.server_id().context(CHANGED)?)?;
            let result = api::probe(target.route.checked()?, url).await;
            source.route.checked()?;
            target.route.checked()?;
            let Some(access) = denied(result)? else {
                continue;
            };
            let project =
                catalog::resolve(source.route.checked()?, &checkout.machine, &checkout.id)
                    .await?
                    .context(CHANGED)?;
            checkout.verify(&project)?;
            let failure = api::details(target.route.checked()?, url, access).await;
            source.route.checked()?;
            target.route.checked()?;
            return Ok(Some(Self {
                setup: RepositorySetup {
                    target,
                    source: Some((source, project)),
                },
                failure,
            }));
        }
        Ok(None)
    }

    pub fn mount(self, window: &mut Window, cx: &mut App) -> Result<Entity<RepositorySheet>> {
        self.setup.open(Some(self.failure), window, cx)
    }
}

fn denied(result: Result<api::Access>) -> Result<Option<api::Access>> {
    use reqwest::StatusCode;
    match result {
        Ok(access) => Ok((!access.ok).then_some(access)),
        Err(error)
            if error
                .downcast_ref::<desktop_core::ServerError>()
                .is_some_and(|failure| {
                    matches!(
                        failure.status,
                        StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
                    )
                }) =>
        {
            Ok(None)
        }
        Err(_) => anyhow::bail!(
            "Couldn’t check Git access on the destination. Check the connection and try again."
        ),
    }
}

impl RepositoryCheckout {
    pub(super) fn access_url(&self, source: &str) -> Result<&str> {
        let url = self.remote.as_deref().context(CHANGED)?;
        let key = self.repository.as_deref().context(CHANGED)?;
        ensure!(
            self.machine == source && catalog::repository(url).as_deref() == Some(key),
            "{CHANGED}"
        );
        Ok(url)
    }
}

#[cfg(test)]
mod tests {
    use super::{api::Access, denied};
    use desktop_core::ServerError;
    use reqwest::StatusCode;

    #[test]
    fn a_failed_access_check_precedes_any_import() {
        for ok in [false, true] {
            let status = denied(Ok(Access {
                ok,
                code: Some("auth_failed".into()),
            }))
            .unwrap();
            assert_eq!(status.is_some(), !ok);
        }
    }

    #[test]
    fn only_absent_probe_routes_allow_the_legacy_server_flow() {
        for (status, legacy) in [
            (StatusCode::NOT_FOUND, true),
            (StatusCode::METHOD_NOT_ALLOWED, true),
            (StatusCode::UNAUTHORIZED, false),
            (StatusCode::FORBIDDEN, false),
            (StatusCode::SERVICE_UNAVAILABLE, false),
        ] {
            let failure = ServerError {
                status,
                message: "private detail".into(),
            };
            match denied(Err(failure.into())) {
                Ok(result) => assert!(legacy && result.is_none()),
                Err(error) => assert!(!legacy && !error.to_string().contains("private detail")),
            }
        }
        assert!(denied(Err(anyhow::anyhow!("transport interrupted"))).is_err());
    }
}
