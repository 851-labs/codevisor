use super::{Events, Frame};
use anyhow::{Context, Result, ensure};
use gtk::prelude::*;
use webkit2gtk::{
    AuthenticationRequestExt, CacheModel, ColorChooserRequestExt, CookieAcceptPolicy,
    CookieManagerExt, FileChooserRequestExt, NavigationPolicyDecision, NavigationPolicyDecisionExt,
    NavigationType, NetworkProxyMode, OptionMenuExt, PolicyDecision, PolicyDecisionExt,
    PolicyDecisionType, ResponsePolicyDecision, ResponsePolicyDecisionExt, Settings, SettingsExt,
    URIRequestExt, URIResponseExt, WebContext, WebContextExt, WebView, WebViewBuilder, WebViewExt,
    WebsiteDataManagerExt,
};

const CONTENT_POLICY: &str = "default-src 'none'; base-uri 'none'; form-action 'none'; \
    style-src 'unsafe-inline'; img-src data:; sandbox";

const MODEL_POLICY: &str = "default-src 'none'; base-uri 'none'; form-action 'none'; \
    style-src 'unsafe-inline'; script-src 'wasm-unsafe-eval'; connect-src data: blob:; img-src data: blob:";

pub(super) fn build(builder: WebViewBuilder, context: &WebContext, model: bool) -> Result<WebView> {
    let storage = context
        .website_data_manager()
        .context("Missing WebKit storage")?;
    ensure!(
        context.is_ephemeral() && storage.is_ephemeral(),
        "HTML previews require private storage"
    );
    context.set_sandbox_enabled(true);
    ensure!(context.is_sandbox_enabled(), "WebKit sandbox unavailable");
    context.set_cache_model(CacheModel::DocumentViewer);
    storage.set_network_proxy_settings(NetworkProxyMode::NoProxy, None);
    storage.set_persistent_credential_storage_enabled(false);
    storage
        .cookie_manager()
        .context("Missing WebKit cookie store")?
        .set_accept_policy(CookieAcceptPolicy::Never);

    let policy = if model { MODEL_POLICY } else { CONTENT_POLICY };
    let settings = Settings::builder()
        .enable_javascript(model)
        .enable_webgl(model)
        .enable_javascript_markup(false)
        .enable_developer_extras(false)
        .enable_html5_database(false)
        .enable_html5_local_storage(false)
        .enable_page_cache(false)
        .enable_dns_prefetching(false)
        .enable_back_forward_navigation_gestures(false)
        .enable_fullscreen(false)
        .enable_media(false)
        .enable_media_stream(false)
        .enable_webrtc(false)
        .allow_modal_dialogs(false)
        .allow_file_access_from_file_urls(false)
        .allow_universal_access_from_file_urls(false)
        .allow_top_navigation_to_data_urls(false)
        .build();
    let web = builder
        .settings(&settings)
        .default_content_security_policy(policy)
        .build();
    ensure!(
        !storage.is_persistent_credential_storage_enabled()
            && WebViewExt::settings(&web)
                .is_some_and(|s| s.enables_javascript() == model && !s.enables_javascript_markup())
            && web.default_content_security_policy().as_deref() == Some(policy),
        "Could not restrict WebKit preview"
    );
    Ok(web)
}

pub(super) fn install(web: &WebView, events: &Events) {
    {
        let events = events.clone();
        web.connect_load_changed(move |_, state| {
            if state == webkit2gtk::LoadEvent::Finished {
                events.preview_loaded();
            }
        });
    }
    web.drag_dest_unset();
    web.connect_create(|_, _| None);
    web.connect_authenticate(|_, request| {
        request.cancel();
        true
    });
    web.connect_run_file_chooser(|_, request| {
        request.cancel();
        true
    });
    web.connect_run_color_chooser(|_, request| {
        request.cancel();
        true
    });
    web.connect_show_option_menu(|_, menu, _, _| {
        menu.close();
        true
    });
    web.connect_print(|_, _| true);
    web.connect_show_notification(|_, _| true);
    let events = events.clone();
    web.connect_decide_policy(move |_, decision, kind| {
        if allowed(&events, decision, kind) {
            decision.use_();
        } else {
            decision.ignore();
        }
        true
    });
}

impl super::WebView {
    pub(crate) fn preview_query(
        &self,
        query: crate::platform::PreviewQuery<'_>,
        sender: futures::channel::oneshot::Sender<String>,
    ) {
        use javascriptcore::ValueExt;
        let Some(script) = query.script(&self.page.events) else {
            return;
        };
        self.page.web.evaluate_javascript(
            &script,
            Some(if self.page.events.is_model() {
                "CodevisorModel"
            } else {
                "CodevisorHtmlScroll"
            }),
            None,
            None::<&gtk::gio::Cancellable>,
            move |result| {
                if let Ok(value) = result
                    && let Some(text) = value.to_json(0)
                    && let Ok(value) = serde_json::from_str::<String>(&text)
                {
                    let _ = sender.send(value);
                }
            },
        );
    }
}

fn allowed(events: &Events, decision: &PolicyDecision, kind: PolicyDecisionType) -> bool {
    if let Some(nav) = decision.downcast_ref::<NavigationPolicyDecision>() {
        return nav.navigation_action().is_some_and(|action| {
            let uri = action.request().and_then(|request| request.uri());
            if kind == PolicyDecisionType::NavigationAction
                && action.navigation_type() == NavigationType::LinkClicked
                && action.is_user_gesture()
                && let Some(uri) = uri.as_deref()
            {
                events.preview_link(uri);
            }
            allow_navigation(events, kind, action.navigation_type(), uri.as_deref())
        });
    }
    if kind == PolicyDecisionType::Response
        && let Some(response) = decision.downcast_ref::<ResponsePolicyDecision>()
        && response.is_main_frame_main_resource()
        && response.is_mime_type_supported()
        && let Some(uri) = response.response().and_then(|resource| resource.uri())
    {
        return events.allow(&uri, Frame::Response);
    }
    false
}

fn allow_navigation(
    events: &Events,
    kind: PolicyDecisionType,
    navigation: NavigationType,
    uri: Option<&str>,
) -> bool {
    kind == PolicyDecisionType::NavigationAction
        && matches!(
            navigation,
            NavigationType::Other | NavigationType::LinkClicked | NavigationType::Reload
        )
        && uri.is_some_and(|uri| events.allow(uri, Frame::Main))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::Config;
    use NavigationType::*;
    use PolicyDecisionType::{NavigationAction, NewWindowAction};

    #[test]
    fn webkit_allows_inline_loads_and_fragments_but_never_new_windows_or_forms() {
        let (sender, inbox) = async_channel::unbounded();
        let events = Events::new(sender, &Config::Preview(crate::platform::Preview::Html));
        for (kind, navigation, uri, allowed) in [
            (NavigationAction, Other, Some("about:blank"), true),
            (
                NavigationAction,
                LinkClicked,
                Some("about:blank#part"),
                true,
            ),
            (NavigationAction, Reload, Some("about:blank"), true),
            (NewWindowAction, LinkClicked, Some("about:blank"), false),
            (NewWindowAction, Other, Some("about:blank#part"), false),
            (NavigationAction, FormSubmitted, Some("about:blank"), false),
            (
                NavigationAction,
                FormResubmitted,
                Some("about:blank"),
                false,
            ),
            (NavigationAction, Other, None, false),
            (
                NavigationAction,
                LinkClicked,
                Some("https://site.test"),
                false,
            ),
        ] {
            assert_eq!(
                allow_navigation(&events, kind, navigation, uri),
                allowed,
                "{kind:?} {navigation:?} {uri:?}"
            );
        }
        assert!(inbox.is_empty());
    }
}
