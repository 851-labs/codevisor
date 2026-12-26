use crate::{
    MachinesPane, Page,
    api::Data,
    catalog::{Account, Profile, Vendor},
    editor::{Editor, OptionLoad, Target},
    fields::Options,
    sandbox_api::Source,
};
use gpui::Context;
use std::rc::Rc;

struct Form<'a> {
    account: &'a Account,
    vendor: &'a Vendor,
    profile: Option<&'a Profile>,
}

impl<'a> Form<'a> {
    fn resolve(data: &'a Data, account_id: &str, profile_id: Option<&str>) -> Option<Self> {
        let catalog = &data.catalog;
        let account = catalog.account(account_id)?;
        let vendor = catalog.vendor(&account.provider)?;
        let profile = match profile_id {
            Some(id) => Some(catalog.profile(id).filter(|profile| {
                profile.account_id.as_deref() == Some(account_id)
                    && profile.provider == account.provider
                    && profile.source == account.source
            })?),
            None => None,
        };
        Some(Self {
            account,
            vendor,
            profile,
        })
    }
}

struct Request {
    revision: Rc<()>,
    source: Source,
}

impl Request {
    fn finish(self, editor: &mut Editor, data: &Data, options: Option<Options>) {
        if !Rc::ptr_eq(&editor.choices_revision, &self.revision) {
            return;
        }
        let Target::Profile {
            account,
            vendor,
            id,
        } = &editor.target
        else {
            return;
        };
        editor.option_load = OptionLoad::Unavailable;
        let Some(options) = options else {
            return;
        };
        let Some(form) = Form::resolve(data, account, id.as_deref()) else {
            return;
        };
        if form.account.source != self.source || form.vendor.id != *vendor {
            return;
        }
        let mut merged = data.host_options(form.account);
        merged.maximums.extend(options.maximums);
        merged.choices = options.choices;
        editor.fit_profile(form.vendor, form.profile, &merged);
    }
}

impl MachinesPane {
    pub(crate) fn open_profile(
        &mut self,
        account_id: String,
        profile_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        if self.write.is_some() || self.confirmation.is_some() || !matches!(self.page, Page::Main) {
            return;
        }
        let Some(form) = Form::resolve(&self.data, &account_id, profile_id.as_deref()) else {
            self.error = Some("This profile isn’t available anymore.".into());
            cx.notify();
            return;
        };
        let limits = self.data.host_options(form.account);
        self.edit(
            Editor::profile(form.vendor, form.account, form.profile, &limits),
            cx,
        );
        self.load_profile_options(cx);
    }

    pub(crate) fn resume_profile_options(&mut self, rejected: bool, cx: &mut Context<Self>) {
        if let Page::Editor(editor) = &self.page
            && (editor.option_load == OptionLoad::Loading || (rejected && editor.new_profile()))
        {
            self.load_profile_options(cx);
        }
    }

    pub(crate) fn load_profile_options(&mut self, cx: &mut Context<Self>) {
        if self.write.is_some() || self.read.is_some() || self.confirmation.is_some() {
            return;
        }
        let Page::Editor(editor) = &mut self.page else {
            return;
        };
        let Target::Profile {
            account, vendor, ..
        } = &editor.target
        else {
            return;
        };
        let Some(owner) = self
            .data
            .catalog
            .account(account)
            .filter(|a| a.provider == *vendor)
        else {
            return;
        };
        let source = owner.source;
        let id = account.clone();
        let api = self.api.clone();
        editor.option_load = OptionLoad::Loading;
        editor.choices_revision = Rc::new(());
        let request = Request {
            source,
            revision: editor.choices_revision.clone(),
        };
        self.read = Some(desktop_ui::run(
            cx,
            async move { source.options(&api, &id).await },
            move |pane, options, _| {
                pane.read = None;
                if let Page::Editor(editor) = &mut pane.page {
                    request.finish(editor, &pane.data, options.ok());
                }
            },
        ));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{Data, Editor, Form, OptionLoad, Options, Request, Source};
    use serde_json::{from_value, json};

    fn setup() -> (Data, Editor) {
        let mut data = Data::default();
        data.catalog.vendors.providers.push(from_value(json!({
            "id":"provider","displayName":"Provider","sandboxNoun":"sandbox","tested":true,
            "accountFields":[], "profileFields":[
                {"key":"cpu","label":"CPU","type":"number","default":8,"required":false,"steps":[1,2,4,8]}
            ]
        })).unwrap());
        data.catalog.accounts.push(
            from_value(json!({
                "id":"provider-a","provider":"provider","values":{},"secretsSet":[]
            }))
            .unwrap(),
        );
        let form = Form::resolve(&data, "provider-a", None).unwrap();
        let editor = Editor::profile(form.vendor, form.account, None, &Options::default());
        (data, editor)
    }

    fn request(editor: &Editor) -> Request {
        Request {
            revision: editor.choices_revision.clone(),
            source: Source::Server,
        }
    }

    fn limited() -> Options {
        from_value(json!({"maximums":{"cpu":3}})).unwrap()
    }

    #[test]
    fn stale_requests_cannot_replace_a_reopened_form_or_a_different_source() {
        let (mut data, mut editor) = setup();
        let (_, previous) = setup();
        request(&previous).finish(&mut editor, &data, Some(limited()));
        assert!(editor.option_load == OptionLoad::Ready);
        assert_eq!(editor.text("cpu"), "8");
        data.catalog.accounts[0].source = Source::Cloud;
        request(&editor).finish(&mut editor, &data, Some(limited()));
        assert!(editor.option_load == OptionLoad::Unavailable);
        assert_eq!(editor.text("cpu"), "8");
    }

    #[test]
    fn provider_failure_preserves_last_good_options_until_a_successful_retry() {
        let (data, mut editor) = setup();
        let stale = request(&editor);
        request(&editor).finish(&mut editor, &data, Some(limited()));
        assert_eq!(editor.text("cpu"), "3");
        stale.finish(&mut editor, &data, None);
        assert!(editor.option_load == OptionLoad::Ready);
        request(&editor).finish(&mut editor, &data, None);
        assert!(editor.option_load == OptionLoad::Unavailable);
        assert_eq!(editor.text("cpu"), "3");
        request(&editor).finish(&mut editor, &data, Some(Options::default()));
        assert!(editor.option_load == OptionLoad::Ready);
        assert_eq!(editor.text("cpu"), "8");
    }

    #[test]
    fn existing_profile_must_match_account_vendor_and_source_before_opening() {
        let (mut data, _) = setup();
        let resolve = |data: &Data| Form::resolve(data, "provider-a", Some("existing")).is_some();
        assert!(!resolve(&data));
        data.catalog.profiles.push(from_value(json!({
            "id":"existing","provider":"provider","accountId":"provider-a","name":"Profile","values":{}
        })).unwrap());
        assert!(resolve(&data));
        data.catalog.profiles[0].account_id = Some("provider-b".into());
        assert!(!resolve(&data));
        data.catalog.profiles[0].account_id = Some("provider-a".into());
        data.catalog.profiles[0].source = Source::Cloud;
        assert!(!resolve(&data));
        data.catalog.profiles[0].source = Source::Server;
        data.catalog.profiles[0].provider = "other".into();
        assert!(!resolve(&data));
    }
}
