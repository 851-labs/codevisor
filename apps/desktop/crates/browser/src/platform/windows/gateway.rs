use super::*;

pub(super) fn status(args: &ICoreWebView2NavigationCompletedEventArgs) -> Option<i32> {
    let mut code = 0;
    unsafe {
        args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()
            .ok()?
            .HttpStatusCode(&mut code)
            .ok()?;
    }
    Some(code)
}

pub(super) fn observe(web: &ICoreWebView2, loading: Rc<Loading>) -> WinResult<()> {
    let mut token = 0;
    unsafe {
        web.cast::<ICoreWebView2_2>()?
            .add_WebResourceResponseReceived(
                &WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args
                        && loading.active()
                    {
                        let _ = inspect(&args, &loading);
                    }
                    Ok(())
                })),
                &mut token,
            )
    }
}

fn inspect(
    args: &ICoreWebView2WebResourceResponseReceivedEventArgs,
    loading: &Loading,
) -> WinResult<()> {
    unsafe {
        let response = args.Response()?;
        let mut code = 0;
        response.StatusCode(&mut code)?;
        if code == 502 {
            let request = args.Request()?;
            let url = string(|value| request.Uri(value))?;
            let destination = string(|value| {
                request
                    .Headers()?
                    .GetHeader(::windows::core::w!("Sec-Fetch-Dest"), value)
            })?;
            let length = string(|value| {
                response
                    .Headers()?
                    .GetHeader(::windows::core::w!("Content-Length"), value)
            })?;
            loading.gateway(&url, &destination, &length);
        }
    }
    Ok(())
}
