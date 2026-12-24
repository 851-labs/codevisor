use super::*;
use credentials::api_key;

impl Method {
    pub(super) fn id(&self) -> &str {
        match self {
            Self::Pi(id) | Self::OpenCode { id, .. } => id,
        }
    }

    pub(super) fn oauth(&self) -> bool {
        match self {
            Self::Pi(kind) | Self::OpenCode { kind, .. } => kind == "oauth",
        }
    }

    pub(super) fn valid(&self, backend: &Backend) -> bool {
        match (backend, self) {
            (Backend::Pi, Self::Pi(method)) => matches!(method.as_str(), "api_key" | "oauth"),
            (
                Backend::OpenCode(_),
                Self::OpenCode {
                    id, kind, prompts, ..
                },
            ) => {
                let mut fields = HashSet::new();
                valid_id(id)
                    && matches!(kind.as_str(), "api" | "oauth")
                    && prompts.iter().all(|p| {
                        valid_id(&p.key)
                            && fields.insert(&p.key)
                            && matches!(p.kind.as_str(), "text" | "select" | "secret")
                            && p.when
                                .as_ref()
                                .is_none_or(|when| matches!(when.op.as_str(), "eq" | "neq"))
                    })
            }
            _ => false,
        }
    }

    pub(super) fn label(&self) -> Option<String> {
        match self {
            Self::Pi(method) => match method.as_str() {
                "api_key" => Some("API Key".into()),
                "oauth" => Some("Provider Account".into()),
                _ => None,
            },
            Self::OpenCode { label, .. } => Some(label.clone()),
        }
    }

    pub(super) fn request(&self) -> Value {
        match self {
            Self::Pi(method) => json!({"method":method}),
            Self::OpenCode { id, .. } => json!({"methodId":id}),
        }
    }

    fn inputs(&self, values: &Values) -> Option<Value> {
        let Self::OpenCode { prompts, .. } = self else {
            return None;
        };
        let mut inputs = serde_json::Map::new();
        for prompt in prompts {
            if prompt.visible(values)
                && let Some(answer) = values.optional(&input(&prompt.key))
            {
                inputs.insert(prompt.key.clone(), json!(answer));
            }
        }
        (!inputs.is_empty()).then_some(Value::Object(inputs))
    }

    pub(super) fn body(&self, values: &Values) -> Result<Value> {
        let mut body = self.request();
        if let Some(inputs) = self.inputs(values) {
            body["inputs"] = inputs;
        }
        if matches!(self, Self::OpenCode { kind, .. } if kind == "api") {
            body["apiKey"] = json!(api_key(values)?);
        }
        Ok(body)
    }

    pub(super) fn start(&self, login: Login) -> Action {
        let (api, prompts, label) = match self {
            Self::Pi(method) if method == "api_key" && login.shared() => (true, vec![], "API Key"),
            Self::OpenCode {
                kind,
                prompts,
                label,
                ..
            } if kind == "api" || !prompts.is_empty() => {
                (kind == "api", prompts.clone(), label.as_str())
            }
            _ => return login.begin(self.request()),
        };
        let method = self.clone();
        let title = format!("{} · {label}", login.name);
        let note = login.destination();
        Action::edit(move || {
            let login = login.clone();
            let method = method.clone();
            let mut form = Form::new(
                title.clone(),
                if api { "Save" } else { "Sign In" },
                move |values| {
                    if api && login.shared() {
                        return login.save_key(api_key(values)?, method.inputs(values));
                    }
                    Ok(login.begin(method.body(values)?))
                },
            )
            .note(note.clone())
            .require_complete();
            for prompt in &prompts {
                form = form.field(prompt.field(&input(&prompt.key)));
            }
            if api {
                form = form.field(credentials::key_field());
            }
            form
        })
    }
}

pub(super) fn input(key: &str) -> String {
    format!("input:{key}")
}

impl Prompt {
    fn visible(&self, values: &Values) -> bool {
        self.when.as_ref().is_none_or(|when| {
            values
                .0
                .get(&input(&when.key))
                .is_some_and(|v| (v == &when.value) == (when.op == "eq"))
        })
    }

    fn sensitive(&self) -> bool {
        if self.kind == "select" {
            return false;
        }
        if matches!(self.kind.as_str(), "secret" | "manual_code") {
            return true;
        }
        [&self.key, &self.message].iter().any(|field| {
            let name = field.to_lowercase().replace(['-', '_', ' '], "");
            matches!(name.as_str(), "key" | "code")
                || [
                    "token",
                    "secret",
                    "password",
                    "apikey",
                    "accesskey",
                    "authorizationcode",
                    "passcode",
                ]
                .iter()
                .any(|part| name.contains(part))
        })
    }

    pub(super) fn initial(&self) -> Option<&String> {
        if self.sensitive() {
            return None;
        }
        self.default_value.as_ref().or_else(|| {
            self.options
                .first()
                .filter(|_| self.kind == "select")
                .map(|o| &o.value)
        })
    }

    pub(super) fn field(&self, key: &str) -> Field {
        let mut field = Field::new(key, self.message.clone());
        if !self.sensitive() {
            field = field.hint(self.placeholder.clone().unwrap_or_default());
        }
        if self.required.unwrap_or(true) {
            field = field.required();
        }
        if self.kind == "select" {
            field = field.choice(
                self.options
                    .iter()
                    .map(|o| {
                        let label = o.hint.as_ref().map_or_else(
                            || o.label.clone(),
                            |hint| format!("{} — {hint}", o.label),
                        );
                        (o.value.clone(), label)
                    })
                    .collect(),
            );
        } else if self.sensitive() {
            field = field.secret();
        }
        if let Some(value) = self.initial() {
            field = field.initial(value.clone());
        }
        if let Some(when) = &self.when {
            field = field.when(input(&when.key), when.value.clone(), when.op == "eq");
        }
        field
    }
}
