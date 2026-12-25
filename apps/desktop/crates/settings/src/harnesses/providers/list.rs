use super::*;
use desktop_ui::choices::Item;

impl chooser::Source for Catalog {
    fn items(&self) -> Vec<(String, Item)> {
        self.providers
            .iter()
            .filter(|p| p.available())
            .map(|provider| {
                let item = Item::new(&provider.name, provider.detail()).terms(&provider.id);
                (provider.id.clone(), item)
            })
            .collect()
    }

    fn select(&self, page: &Page, id: &str) -> Option<Action> {
        let Page::HarnessAccounts(account) = page else {
            return None;
        };
        if !account.adding_provider
            || !account.same_account(&self.page)
            || !self.page.host.connected()
        {
            return None;
        }
        let provider = self
            .providers
            .iter()
            .find(|p| p.id == id && p.available())?;
        let login = Login::new(&self.page.host, self, provider);
        let choices: Vec<_> = provider
            .methods
            .iter()
            .filter_map(|method| {
                let label = method.label()?;
                let action = provider.start(&login, method, &label);
                Some((method.id().to_owned(), label, action))
            })
            .collect();
        let selection = page.clone();
        Some(Action::edit(move || {
            sign_in(&login, &selection, choices.clone())
        }))
    }
}

impl Catalog {
    pub(super) fn chooser(&self, ui: &Ui) -> Div {
        let close = ui.button(
            "close-provider-picker",
            "Done",
            Action::new(|pane, _| picker(pane, false)),
        );
        let view = ui.stack().gap(px(6.)).child(
            row()
                .child(div().flex_1().child("Add Provider"))
                .child(close),
        );
        if let Some(choices) = &ui.pane.chooser {
            view.child(div().w_full().h(px(292.)).child(choices.clone()))
        } else {
            view.child(ui.empty("Loading providers…"))
        }
    }
}

impl Provider {
    fn detail(&self) -> String {
        if self.credential_type.is_some() {
            "Signed In".into()
        } else if self.stored {
            "Key configured".into()
        } else {
            self.methods
                .iter()
                .filter_map(Method::label)
                .collect::<Vec<_>>()
                .join(" · ")
        }
    }
}

fn sign_in(login: &Login, page: &Page, options: Vec<(String, String, Action)>) -> Form {
    let methods = options
        .iter()
        .map(|(id, label, _)| (id.clone(), label.clone()))
        .collect::<Vec<_>>();
    let page = page.clone();
    let mut form = Form::new(
        format!("Sign In to {}", login.name),
        "Continue",
        move |values| {
            let Some((_, _, start)) = options.iter().find(|(id, _, _)| id == values.raw("method"))
            else {
                anyhow::bail!("Choose a sign-in method.");
            };
            let page = page.clone();
            let start = start.clone();
            Ok(Action::new(move |pane, cx| {
                if pane.history.current != page
                    || !matches!(&page, Page::HarnessAccounts(account) if account.host.connected())
                {
                    return;
                }
                pane.leave_form();
                picker(pane, false);
                start.invoke(pane, cx);
            }))
        },
    )
    .note(login.destination());
    if let Some((id, _)) = methods.first() {
        form = form.field(
            Field::new("method", "Sign-in method")
                .initial(id)
                .choice(methods),
        );
    }
    form
}

#[cfg(test)]
mod tests;
