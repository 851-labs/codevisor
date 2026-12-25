use super::*;
use crate::platform::links::LINK_MENU;

pub(super) fn install(web: &ICoreWebView2, events: Events) -> WinResult<()> {
    let Ok(view) = web.cast::<ICoreWebView2_11>() else {
        return Ok(());
    };
    let handler = ContextMenuRequestedEventHandler::create(Box::new(move |view, args| {
        if let (Some(view), Some(args)) = (view, args) {
            events.page_pressed();
            populate(&view, &args, &events)?;
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe { view.add_ContextMenuRequested(&handler, &mut token) }
}

fn populate(
    web: &ICoreWebView2,
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
    events: &Events,
) -> WinResult<()> {
    unsafe {
        let target = args.ContextMenuTarget()?;
        let mut has_link = Default::default();
        target.HasLinkUri(&mut has_link)?;
        if !has_link.as_bool() {
            return Ok(());
        }
        let Some(link) = events.link(&string(|p| target.LinkUri(p))?) else {
            return Ok(());
        };
        let env = web
            .cast::<ICoreWebView2_2>()?
            .Environment()?
            .cast::<ICoreWebView2Environment9>()?;
        let items = args.MenuItems()?;
        let mut count = 0;
        items.Count(&mut count)?;
        for index in (0..count).rev() {
            let item = items.GetValueAtIndex(index)?;
            if matches!(
                string(|p| item.Name(p))?.as_str(),
                "openLinkInNewWindow" | "openLinkInNewTab" | "copyLink"
            ) {
                items.RemoveValueAtIndex(index)?;
            }
        }
        for (index, (label, action)) in LINK_MENU.into_iter().enumerate() {
            let item = env.CreateContextMenuItem(
                &HSTRING::from(label),
                None,
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
            )?;
            let events = events.clone();
            let link = link.clone();
            let perform = CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                events.link_action(&link, action, handlers::pressed(16));
                Ok(())
            }));
            let mut token = 0;
            item.add_CustomItemSelected(&perform, &mut token)?;
            items.InsertValueAtIndex(index as u32, &item)?;
        }
    }
    Ok(())
}
