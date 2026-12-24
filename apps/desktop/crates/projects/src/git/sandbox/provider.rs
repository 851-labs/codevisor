use anyhow::{Context as _, Result, ensure};

use super::super::api::{AuthStatus, Flow, Login};

pub(super) struct GitHost {
    pub name: String,
    pub service: &'static str,
    pub cli: Option<&'static str>,
    device_path: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Review {
    SignIn,
    Install,
    Manual,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Approval {
    Ready,
    Review(Review),
    SignIn,
}

impl GitHost {
    pub fn recognized(name: String) -> Option<Self> {
        let (service, cli, device_path) = match name.as_str() {
            "github.com" => ("GitHub", Some("gh"), Some("/login/device")),
            "bitbucket.org" => ("Bitbucket", None, None),
            domain if domain.starts_with("gitlab.") && valid_domain(domain) => {
                ("GitLab", Some("glab"), Some("/oauth/device"))
            }
            _ => return None,
        };
        Some(Self {
            name,
            service,
            cli,
            device_path,
        })
    }

    pub fn review(&self, status: Option<AuthStatus>) -> Result<Option<Review>> {
        let Some(status) = status else {
            return Ok(None);
        };
        ensure!(
            status.host.eq_ignore_ascii_case(&self.name)
                && status
                    .provider
                    .as_deref()
                    .is_none_or(|id| id.eq_ignore_ascii_case(self.service)),
            "The Git host changed."
        );
        if status.copies_to_sandboxes != Some(true) || status.signed_in {
            return Ok(None);
        }
        if !status.supported || self.cli.is_none() {
            return Ok(Some(Review::Manual));
        }
        ensure!(
            status
                .cli
                .as_deref()
                .is_none_or(|cli| self.cli == Some(cli)),
            "The Git command changed."
        );
        Ok(Some(if status.cli_installed {
            Review::SignIn
        } else {
            Review::Install
        }))
    }

    pub fn approval(
        &self,
        status: Option<AuthStatus>,
        consent: Option<Review>,
    ) -> Result<Approval> {
        let status = status.context("Couldn’t recheck Git sign-in.")?;
        Ok(match self.review(Some(status))? {
            None => Approval::Ready,
            Some(review) if consent == Some(review) && review != Review::Manual => Approval::SignIn,
            Some(review) => Approval::Review(review),
        })
    }

    pub fn validate(&self, flow: &Flow) -> Result<()> {
        ensure!(
            flow.provider
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(self.service))
                && flow
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
            "Unexpected sign-in response."
        );
        if let Login::Waiting {
            user_code,
            verification_url,
        } = &flow.state
        {
            let path = self
                .device_path
                .ok_or_else(|| anyhow::anyhow!("Unsupported Git host."))?;
            ensure!(
                valid_code(user_code)
                    && verification_url.trim_end_matches('/')
                        == format!("https://{}{path}", self.name),
                "Couldn’t verify the sign-in instructions."
            );
        }
        Ok(())
    }
}

fn valid_domain(domain: &str) -> bool {
    domain.len() <= 253
        && domain.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn valid_code(code: &str) -> bool {
    code.len() <= 64
        && code.contains('-')
        && code
            .split('-')
            .all(|part| part.len() >= 4 && part.bytes().all(|b| b.is_ascii_alphanumeric()))
}
