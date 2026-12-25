#[cfg(all(target_os = "linux", feature = "x11"))]
mod linux;

use anyhow::Result;
use gpui::{App, PathPromptOptions};
use std::path::{Path, PathBuf};

type Selection<T = Vec<PathBuf>> = Result<Option<T>>;

pub fn prompt_for_new_path(
    cx: &mut App,
    directory: &Path,
    name: &str,
) -> impl Future<Output = Result<Selection<PathBuf>>> + Send + 'static + use<> {
    #[cfg(all(target_os = "linux", feature = "x11"))]
    let fallback = (cx.active_window(), directory.to_owned(), name.to_owned());
    let request = cx.prompt_for_new_path(directory, Some(name));
    #[cfg(all(target_os = "linux", feature = "x11"))]
    let request = cx.spawn(async move |cx| {
        let (owner, directory, name) = fallback;
        resolve(request.await, linux::save(cx, owner, &directory, &name)).await
    });
    async move { request.await.map_err(Into::into) }
}

pub fn prompt_for_paths(
    cx: &mut App,
    options: PathPromptOptions,
) -> impl Future<Output = Result<Selection>> + Send + 'static + use<> {
    #[cfg(all(target_os = "linux", feature = "x11"))]
    let (owner, fallback) = (cx.active_window(), options.clone());
    let request = cx.prompt_for_paths(options);
    #[cfg(all(target_os = "linux", feature = "x11"))]
    let request =
        cx.spawn(async move |cx| resolve(request.await, linux::choose(cx, owner, fallback)).await);
    async move { request.await.map_err(Into::into) }
}

#[cfg(any(test, all(target_os = "linux", feature = "x11")))]
async fn resolve<E, T>(
    result: Result<Selection<T>, E>,
    fallback: impl Future<Output = Selection<T>>,
) -> Result<Selection<T>, E> {
    let Ok(Err(error)) = &result else {
        return result;
    };
    let unavailable = error.chain().any(|cause| {
        let message = cause.to_string();
        message == "Couldn't open file picker due to missing xdg-desktop-portal implementation."
            || message
                .contains("org.freedesktop.portal.Desktop was not provided by any .service files")
    });
    if unavailable {
        Ok(fallback.await)
    } else {
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::anyhow;
    use gpui::block_on;
    use std::future::ready;

    #[test]
    fn save_uses_the_single_destination_only_when_the_portal_is_missing() {
        let path = PathBuf::from("/tmp/Team notes α.txt");
        let unavailable = anyhow!(
            "Portal request failed: org.freedesktop.zbus.Error: The name org.freedesktop.portal.Desktop was not provided by any .service files"
        );
        let save: Result<Result<Option<PathBuf>>, ()> =
            block_on(resolve(Ok(Err(unavailable)), ready(Ok(Some(path.clone())))));
        assert_eq!(save.unwrap().unwrap(), Some(path));
    }

    #[test]
    fn cancelling_a_save_or_losing_the_window_never_reopens_a_dialog() {
        let finish = |reply: Result<Result<Option<PathBuf>>, &'static str>| {
            block_on(resolve(reply, async {
                panic!("unexpected second save dialog")
            }))
        };
        assert!(finish(Ok(Ok(None))).unwrap().unwrap().is_none());
        assert_eq!(finish(Err("closed")).unwrap_err(), "closed");
        let denied = anyhow!("org.freedesktop.DBus.Error.AccessDenied");
        assert_eq!(
            finish(Ok(Err(denied))).unwrap().unwrap_err().to_string(),
            "org.freedesktop.DBus.Error.AccessDenied"
        );
    }

    #[test]
    fn missing_portals_forward_the_native_selection_or_cancellation() {
        let service = anyhow!(
            "org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.portal.Desktop was not provided by any .service files"
        );
        let files = vec![PathBuf::from("/tmp/a b"), PathBuf::from("/tmp/c")];
        let result = block_on(resolve::<(), _>(
            Ok(Err(service.context("Open File"))),
            ready(Ok(Some(files.clone()))),
        ));
        assert_eq!(result.unwrap().unwrap(), Some(files));

        let missing =
            anyhow!("Couldn't open file picker due to missing xdg-desktop-portal implementation.");
        let result = block_on(resolve::<(), Vec<PathBuf>>(
            Ok(Err(missing)),
            ready(Ok(None)),
        ));
        assert_eq!(result.unwrap().unwrap(), None);
    }

    #[test]
    fn replies_and_other_portal_failures_never_prompt_again() {
        let finish = |reply: Result<Selection, &'static str>| {
            block_on(resolve(reply, async { panic!("unexpected second prompt") }))
        };
        let paths = Some(vec![PathBuf::from("/tmp/a")]);
        assert_eq!(finish(Ok(Ok(paths.clone()))).unwrap().unwrap(), paths);
        assert_eq!(finish(Ok(Ok(None))).unwrap().unwrap(), None);
        assert_eq!(finish(Err("closed")).unwrap_err(), "closed");
        for message in [
            "org.freedesktop.DBus.Error.AccessDenied: org.freedesktop.portal.Desktop",
            "org.freedesktop.DBus.Error.NoReply: org.freedesktop.portal.Desktop timed out",
            "org.freedesktop.DBus.Error.ServiceUnknown: The name org.example.Other was not provided by any .service files",
            "Failed to connect to the session bus",
        ] {
            let error = finish(Ok(Err(anyhow!(message)))).unwrap().unwrap_err();
            assert_eq!(error.to_string(), message);
        }
    }
}
