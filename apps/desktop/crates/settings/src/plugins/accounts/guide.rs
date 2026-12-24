mod load;

use super::*;
use anyhow::ensure;
pub(super) use load::start;
use load::{Response, request};
use reqwest::Method;
use std::{cell::Cell, rc::Rc};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Guide {
    account_id: String,
    title: String,
    summary: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    title: String,
    detail: String,
    hint: Option<String>,
    link: Option<Link>,
    #[serde(default)]
    fields: Vec<String>,
}

#[derive(Deserialize)]
struct Link {
    title: String,
    url: String,
}

struct SetupGuide {
    path: String,
    guide: Guide,
    fields: Vec<ConfigField>,
    cloud_step: Option<String>,
    furthest: Cell<usize>,
}

impl Guide {
    fn valid(&self, id: &str, fields: &[ConfigField]) -> bool {
        let mut keys = std::collections::HashSet::new();
        self.account_id == id
            && !self.steps.is_empty()
            && fields.iter().all(|field| keys.insert(&field.key))
            && fields.iter().filter(|f| f.needs_input()).all(|field| {
                self.steps
                    .iter()
                    .any(|step| step.fields.contains(&field.key))
            })
            && self.steps.iter().all(|step| {
                step.fields
                    .iter()
                    .all(|key| fields.iter().any(|f| f.key == *key))
            })
    }
}

impl Step {
    fn instructions(&self) -> &str {
        if self.detail.trim().is_empty() {
            return self.hint.as_deref().unwrap_or_default();
        }
        &self.detail
    }
}

impl Link {
    fn resolve(&self, fields: &[ConfigField], earlier: &[Step], values: &Values) -> Result<String> {
        let mut url = self.url.clone();
        let (address, fragment) = url.split_once('#').unwrap_or((&url, ""));
        let (base, query) = address.split_once('?').unwrap_or((address, ""));
        ensure!(
            !base.contains("{{")
                && !fragment.contains("{{")
                && query.split('&').all(|pair| {
                    let key = pair.split_once('=').map_or(pair, |(key, _)| key);
                    !key.contains("{{")
                })
                && action::safe_link(&url),
            "This setup link cannot be opened safely."
        );
        for field in fields.iter().filter(|f| {
            f.safe_for_link() && earlier.iter().any(|step| step.fields.contains(&f.key))
        }) {
            let placeholder = format!("{{{{fields.{}}}}}", field.key);
            if url.contains(&placeholder) {
                let Some(value) = values.optional(&config::input_key(&field.key)) else {
                    anyhow::bail!("Go back and complete the earlier steps first.");
                };
                config::submitted(std::slice::from_ref(field), values)?;
                url = url.replace(&placeholder, &segment(value));
            }
        }
        ensure!(
            !url.contains("{{") && action::safe_link(&url),
            "This setup link includes an unsupported field."
        );
        Ok(url)
    }
}

impl SetupGuide {
    fn form(self: &Rc<Self>) -> Form {
        let mut form = self.step(0);
        if let Some(title) = &self.cloud_step {
            form = form.field(Field::new("cloud", format!("1. {title}")).info("Done"));
        }
        let mut remaining = self.fields.iter().collect::<Vec<_>>();
        for (index, step) in self.guide.steps.iter().enumerate() {
            let title = format!("{}. {}", self.number(index), step.title);
            form = form
                .field(
                    Field::new(format!("current-{index}"), title.clone())
                        .help(step.instructions())
                        .info("Current"),
                )
                .field(Field::new(format!("upcoming-{index}"), title.clone()).info(""))
                .field(
                    Field::new(format!("visited-{index}"), title.clone())
                        .button("Resume", self.move_to(index, None)),
                )
                .field(
                    Field::new(format!("done-{index}"), format!("✓ {title}"))
                        .button("Review", self.move_to(index, None)),
                );
            for key in &step.fields {
                if let Some(i) = remaining.iter().position(|f| &f.key == key) {
                    let field = remaining.remove(i);
                    form = config::fields(form, std::slice::from_ref(field), &Value::Null, &[]);
                }
            }
        }
        for field in remaining {
            form = config::fields(form, std::slice::from_ref(field), &Value::Null, &[]);
        }
        form
    }

    fn number(&self, index: usize) -> usize {
        index + 1 + usize::from(self.cloud_step.is_some())
    }

    fn visible_keys(&self, index: usize) -> Vec<String> {
        let mut keys = vec!["cloud".to_owned()];
        for i in 0..self.guide.steps.len() {
            let status = if i == index {
                "current"
            } else if i < self.furthest.get() {
                "done"
            } else if i == self.furthest.get() {
                "visited"
            } else {
                "upcoming"
            };
            keys.push(format!("{status}-{i}"));
        }
        keys.extend(
            self.guide.steps[index]
                .fields
                .iter()
                .map(|key| config::input_key(key)),
        );
        keys
    }

    fn step(self: &Rc<Self>, index: usize) -> Form {
        self.furthest.set(self.furthest.get().max(index));
        let step = &self.guide.steps[index];
        let count = self.guide.steps.len();
        let title = format!(
            "{} · {} of {}",
            self.guide.title,
            self.number(index),
            self.number(count - 1)
        );
        let last = index + 1 == count;
        let label = match (&step.link, last) {
            (_, true) => "Connect",
            (Some(link), _) => &link.title,
            _ => "Continue",
        };
        let flow = self.clone();
        let mut form = Form::new(title, label, move |values| flow.advance(index, values))
            .step(self.visible_keys(index));
        if index == 0 {
            form = form.note(self.guide.summary.clone());
        }
        if last {
            let flow = self.clone();
            form = form.primary(move |values| flow.complete(values).then(|| "Connect".into()));
        }
        if index > 0 {
            form = form.back(self.move_to(index - 1, None));
        }
        match &step.link {
            Some(link) if last => form.extra(link.title.clone(), self.open_link(index)),
            Some(_) if step.fields.is_empty() => {
                form.extra("Already Done", self.move_to(index + 1, None))
            }
            _ => form,
        }
    }

    fn advance(self: &Rc<Self>, index: usize, values: &Values) -> Result<Action> {
        if index + 1 == self.guide.steps.len() {
            return Ok(self.save(self.draft(values)?));
        }
        let step = &self.guide.steps[index];
        for field in self
            .fields
            .iter()
            .filter(|field| step.fields.contains(&field.key))
        {
            config::submitted(std::slice::from_ref(field), values)?;
        }
        let link = step
            .link
            .as_ref()
            .map(|link| link.resolve(&self.fields, &self.guide.steps[..index], values))
            .transpose()?;
        Ok(self.move_to(index + 1, link))
    }

    fn open_link(self: &Rc<Self>, index: usize) -> Action {
        let flow = self.clone();
        Action::new(move |pane, cx| {
            let Some(form) = &pane.form else { return };
            let Some(link) = &flow.guide.steps[index].link else {
                return;
            };
            match link.resolve(&flow.fields, &flow.guide.steps[..index], &form.values(cx)) {
                Ok(url) => Action::link(url).invoke(pane, cx),
                Err(error) => pane.error = Some(error.to_string()),
            }
        })
    }

    fn transition(self: &Rc<Self>, current: &mut Form, index: usize) -> Form {
        let mut next = self.step(index);
        next.fields = std::mem::take(&mut current.fields);
        next
    }

    fn move_to(self: &Rc<Self>, index: usize, link: Option<String>) -> Action {
        let flow = self.clone();
        Action::new(move |pane, cx| {
            if let Some(url) = &link {
                Action::link(url.clone()).invoke(pane, cx);
            }
            let Some(current) = pane.form.as_mut() else {
                return;
            };
            let next = flow.transition(current, index);
            pane.edit(next, cx);
        })
    }

    fn complete(&self, values: &Values) -> bool {
        self.fields.iter().all(|field| field.complete(values))
    }

    fn draft(&self, values: &Values) -> Result<Value> {
        ensure!(
            self.complete(values),
            "Complete all required fields before connecting."
        );
        Ok(json!({"id":self.guide.account_id,"values":config::submitted(&self.fields,values)?}))
    }

    fn save(self: &Rc<Self>, body: Value) -> Action {
        let flow = self.clone();
        Action::with_client(move |pane, client, cx| {
            let path = flow.path.clone();
            let body = body.clone();
            let flow = flow.clone();
            pane.run(
                cx,
                async move {
                    request::<Account>(client.request(Method::POST, &path)?.json(&body)).await
                },
                move |pane, response, cx| flow.finish_save(response, pane, cx),
            );
        })
    }

    fn finish_save(
        self: &Rc<Self>,
        response: Response<Account>,
        pane: &mut SettingsPane,
        cx: &mut Context<SettingsPane>,
    ) {
        match response {
            Response::Success(account) if account.id == self.guide.account_id => pane.saved(cx),
            Response::Success(_) => {
                pane.error = Some("Couldn’t confirm the saved account. Check the plugin’s accounts before trying again.".into());
            }
            Response::InvalidField(key) => {
                if let Some(index) = self
                    .guide
                    .steps
                    .iter()
                    .position(|step| step.fields.contains(&key))
                {
                    self.move_to(index, None).invoke(pane, cx);
                }
                pane.error =
                    Some("The plugin rejected this field. Check its value and try again.".into());
            }
            Response::CloudSignIn(_) => {
                if let Some(current) = &mut pane.form {
                    let form = self
                        .transition(current, self.guide.steps.len() - 1)
                        .extra("Sign In…", Action::event(SettingsEvent::Account));
                    pane.edit(form, cx);
                }
                pane.error = Some("Sign in to Codevisor Cloud, then choose Connect again.".into());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Rc<SetupGuide> {
        let fields = serde_json::from_value(json!([
            {"key":"email","type":"email","label":"Email","required":true},
            {"key":"password","type":"secret","label":"App password","required":true}
        ]))
        .unwrap();
        let guide = serde_json::from_value(json!({
            "accountId":"fixture","title":"Connect","summary":"Message",
            "steps":[
                {"title":"Address","detail":"Address","fields":["email"]},
                {"title":"Create","detail":"Create password","fields":[],
                    "link":{"title":"Open","url":"https://example.test/password?user={{fields.email}}" }},
                {"title":"Save","detail":"Paste password","fields":["password"]}
            ]
        })).unwrap();
        Rc::new(SetupGuide {
            fields,
            guide,
            path: path("server"),
            cloud_step: None,
            furthest: Cell::new(0),
        })
    }

    #[test]
    fn guide_validates_the_current_step_and_saves_all_fields_with_the_resolved_id() {
        let flow = fixture();
        assert!(flow.guide.valid("fixture", &flow.fields));
        assert!(!flow.guide.valid("other", &flow.fields));
        assert!(!flow.guide.valid("fixture", &[]));
        let mut data = Values(
            [
                (
                    config::input_key("email"),
                    " user+alias@example.test ".into(),
                ),
                (config::input_key("password"), String::new()),
            ]
            .into(),
        );
        let mut address = flow.form();
        assert!(address.action(&data).is_ok());
        let mut create = flow.transition(&mut address, 1);
        assert!(create.action(&data).is_ok());
        let mut save = flow.transition(&mut create, 2);
        assert!(save.action(&data).is_err());
        data.0
            .insert(config::input_key("password"), "fixture".into());
        assert!(save.action(&data).is_ok());
        assert_eq!(
            flow.draft(&data).unwrap(),
            json!({
                "id":"fixture", "values":{"email":"user+alias@example.test","password":"fixture"}
            })
        );
        let mut review = flow.transition(&mut save, 0);
        data.0.insert(config::input_key("email"), " ".into());
        assert!(review.action(&data).is_err());
        let resume = flow.transition(&mut review, 2);
        assert!(resume.action(&data).is_err());
        data.0.remove(&config::input_key("email"));
        assert!(flow.draft(&data).is_err());
    }

    #[test]
    fn invalid_step_values_cannot_advance_or_be_used_in_a_later_link() {
        let mut flow = fixture();
        let fields = serde_json::from_value(json!([
            {"key":"email","type":"choice","label":"Address","required":true,
             "choices":[{"value":"work","label":"Work"}]},
            {"key":"password","type":"secret","label":"App password","required":true}
        ]))
        .unwrap();
        Rc::get_mut(&mut flow).unwrap().fields = fields;
        let mut values = Values([(config::input_key("email"), "unknown".into())].into());
        let mut first = flow.form();
        assert!(first.action(&values).is_err());
        values.0.insert(config::input_key("email"), "work".into());
        assert!(first.action(&values).is_ok());
        let next = flow.transition(&mut first, 1);
        assert!(next.action(&values).is_ok());
        values
            .0
            .insert(config::input_key("email"), "unknown".into());
        assert!(next.action(&values).is_err());
    }

    #[test]
    fn guide_links_encode_query_values_and_exclude_secrets_and_unknown_placeholders() {
        let flow = fixture();
        let data = Values(
            [
                (config::input_key("email"), " a+b&x@example.test ".into()),
                (config::input_key("password"), "sensitive".into()),
            ]
            .into(),
        );
        let link = flow.guide.steps[1].link.as_ref().unwrap();
        assert_eq!(
            link.resolve(&flow.fields, &flow.guide.steps[..1], &data)
                .unwrap(),
            "https://example.test/password?user=a%2Bb%26x%40example.test"
        );
        assert!(link.resolve(&flow.fields, &[], &data).is_err());
        for url in [
            "https://{{fields.email}}/path",
            "https://example.test/?{{fields.email}}=value",
            "https://example.test/?foo=1#{{fields.email}}",
            "https://example.test/?user={{fields.password}}",
            "https://example.test/?user={{fields.other}}",
            "file:///file",
        ] {
            let link = Link {
                title: "Open".into(),
                url: url.into(),
            };
            assert!(
                link.resolve(&flow.fields, &flow.guide.steps, &data)
                    .is_err()
            );
        }
    }
}
