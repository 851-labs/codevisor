use super::api::Link;
use super::fields::{Field, web_url};
use anyhow::{Context as _, Result, ensure};
use desktop_core::segment;
use serde::Deserialize;
use url::Url;

#[derive(Deserialize)]
pub(super) struct Outline {
    pub title: String,
    #[serde(default)]
    pub steps: Vec<Step>,
}

#[derive(Deserialize)]
pub(super) struct Resolved {
    #[serde(rename = "accountId")]
    account_id: String,
    #[serde(flatten)]
    outline: Outline,
}

#[derive(Deserialize)]
pub(super) struct Step {
    pub title: String,
    pub detail: String,
    pub link: Option<Link>,
    #[serde(default)]
    pub fields: Vec<String>,
}

pub(super) enum Resolution {
    Cloud(Step),
    Ready(Resolved),
}

pub(super) struct Guide {
    pub path: String,
    pub account_id: String,
    pub steps: Vec<Step>,
    stage: Stage,
}

enum Stage {
    Preview,
    Cloud {
        signed_in: bool,
    },
    Ready {
        first: usize,
        current: usize,
        furthest: usize,
    },
}

#[derive(Debug, PartialEq)]
pub(super) enum Action {
    Retry,
    SignIn,
    Next(Option<String>),
    Connect,
}

impl Guide {
    pub fn new(path: String, account_id: String, steps: Vec<Step>) -> Self {
        Self {
            path,
            account_id,
            steps,
            stage: Stage::Preview,
        }
    }

    pub fn target(&self) -> String {
        format!("{}/{}/guide", self.path, segment(&self.account_id))
    }

    pub fn waiting_for_cloud(&self) -> bool {
        matches!(self.stage, Stage::Cloud { .. })
    }

    pub fn signed_in(&mut self) {
        if let Stage::Cloud { signed_in } = &mut self.stage {
            *signed_in = true;
        }
    }

    pub fn apply(&mut self, resolution: Resolution, fields: &[Field]) -> Result<Option<String>> {
        match resolution {
            Resolution::Cloud(mut step) => {
                if !self.waiting_for_cloud() {
                    step.link = None;
                    step.fields.clear();
                    self.steps.insert(0, step);
                    self.stage = Stage::Cloud { signed_in: false };
                }
                Ok(None)
            }
            Resolution::Ready(resolved) => {
                ensure!(
                    resolved.account_id == self.account_id,
                    "The setup account changed. Try again."
                );
                let Outline { title, mut steps } = resolved.outline;
                validate_steps(&steps, fields)?;
                let first = usize::from(self.waiting_for_cloud());
                if first == 1 {
                    steps.insert(0, self.steps.remove(0));
                }
                self.steps = steps;
                self.stage = Stage::Ready {
                    first,
                    current: first,
                    furthest: first,
                };
                Ok(Some(title))
            }
        }
    }

    pub fn current(&self) -> Option<usize> {
        match self.stage {
            Stage::Preview => None,
            Stage::Cloud { .. } => Some(0),
            Stage::Ready { current, .. } => Some(current),
        }
    }

    pub fn finished(&self, index: usize) -> bool {
        matches!(self.stage, Stage::Ready { current, furthest, .. } if index < furthest && index != current)
    }

    pub fn can_revisit(&self, index: usize) -> bool {
        matches!(self.stage, Stage::Ready { first, current, furthest }
            if (first..=furthest).contains(&index) && index != current)
    }

    pub fn back(&self) -> Option<usize> {
        self.current()?
            .checked_sub(1)
            .filter(|&i| self.can_revisit(i))
    }

    pub fn revisit(&mut self, index: usize) {
        if self.can_revisit(index)
            && let Stage::Ready { current, .. } = &mut self.stage
        {
            *current = index;
        }
    }

    pub fn reject(&mut self, key: &str) {
        if let Some(index) = self.steps.iter().position(|s| s.has(key)) {
            self.revisit(index);
        }
    }

    pub fn advance(&mut self) {
        if let Stage::Ready {
            current, furthest, ..
        } = &mut self.stage
            && *current + 1 < self.steps.len()
        {
            *current += 1;
            *furthest = (*furthest).max(*current);
        }
    }

    pub fn can_save(&self) -> bool {
        matches!(self.stage, Stage::Ready { current, .. } if current + 1 == self.steps.len())
    }

    pub fn primary(&self) -> &str {
        match self.stage {
            Stage::Cloud { signed_in: false } => "Sign In",
            Stage::Cloud { signed_in: true } | Stage::Preview => "Try Again",
            Stage::Ready { .. } if self.can_save() => "Connect",
            Stage::Ready { current, .. } => self.steps[current]
                .link
                .as_ref()
                .map_or("Continue", |link| link.title.as_str()),
        }
    }

    pub fn checks(&self, field: &Field) -> bool {
        matches!(self.stage, Stage::Ready { current, .. }
            if self.can_save() || self.steps[current].has(&field.key))
    }

    pub fn action(&self, fields: &[Field], get: impl Fn(usize) -> String) -> Result<Action> {
        let current = match self.stage {
            Stage::Preview | Stage::Cloud { signed_in: true } => return Ok(Action::Retry),
            Stage::Cloud { signed_in: false } => return Ok(Action::SignIn),
            Stage::Ready { current, .. } => current,
        };
        let step = &self.steps[current];
        for (i, field) in fields.iter().enumerate() {
            if self.checks(field) && field.visible(fields, &get) {
                field.submission(&get(i))?;
            }
        }
        if self.can_save() {
            return Ok(Action::Connect);
        }
        let url = step
            .link
            .as_ref()
            .map(|_| self.link(fields, get))
            .transpose()?;
        Ok(Action::Next(url))
    }

    pub fn link(&self, fields: &[Field], get: impl Fn(usize) -> String) -> Result<String> {
        let Stage::Ready { current, .. } = self.stage else {
            anyhow::bail!("Wait for setup to load.");
        };
        let link = self.steps[current]
            .link
            .as_ref()
            .context("No setup link.")?;
        let mut url = link.url.clone();
        ensure!(safe_link(&url), "This setup link cannot be opened safely.");
        for (i, field) in fields.iter().enumerate() {
            let placeholder = format!("{{{{fields.{}}}}}", field.key);
            if !url.contains(&placeholder) {
                continue;
            }
            ensure!(
                field.safe_for_link()
                    && field.visible(fields, &get)
                    && self.steps[..current]
                        .iter()
                        .any(|step| step.has(&field.key)),
                "This setup link includes an unsupported field."
            );
            let input = get(i);
            let value = input.trim();
            ensure!(
                field.submission(value)?.is_some(),
                "Complete the earlier steps first."
            );
            url = url.replace(&placeholder, &segment(value));
        }
        ensure!(
            !url.contains("{{") && safe_link(&url),
            "This setup link includes an unsupported field."
        );
        Ok(url)
    }
}

impl Step {
    fn has(&self, key: &str) -> bool {
        self.fields.iter().any(|k| k == key)
    }

    pub fn indices<'a>(&'a self, fields: &'a [Field]) -> impl Iterator<Item = usize> + 'a {
        self.fields
            .iter()
            .filter_map(move |key| fields.iter().position(|f| f.key == *key))
    }
}

fn validate_steps(steps: &[Step], fields: &[Field]) -> Result<()> {
    ensure!(!steps.is_empty(), "This plugin returned no setup steps.");
    for step in steps {
        ensure!(
            step.indices(fields).count() == step.fields.len(),
            "This plugin requested an unknown setup field."
        );
    }
    for field in fields.iter().filter(|field| field.needs_input()) {
        ensure!(
            steps.iter().any(|s| s.has(&field.key)),
            "Setup is missing {}.",
            field.label
        );
    }
    Ok(())
}

fn safe_link(text: &str) -> bool {
    if text.chars().any(char::is_control) || !web_url(text) {
        return false;
    }
    let Ok(url) = Url::parse(text) else {
        return false;
    };
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let (base, fragment) = text.split_once('#').unwrap_or((text, ""));
    let (path, query) = base.split_once('?').unwrap_or((base, ""));
    (url.scheme() == "https" || local)
        && !path.contains("{{")
        && !fragment.contains("{{")
        && query
            .split('&')
            .all(|pair| !pair.split('=').next().unwrap_or_default().contains("{{"))
}
