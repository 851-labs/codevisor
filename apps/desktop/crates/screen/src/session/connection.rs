use super::{Failure, InputQueue, Outcome, Pictures, Updates, refusal};
use crate::{
    api::{Host, Info},
    native, setup, vnc,
};
use anyhow::{Context, Result};

pub(super) async fn connect(
    host: &Host,
    preferred: Option<String>,
    open: bool,
    commands: &mut InputQueue,
    updates: &Updates,
    pictures: Pictures,
) -> Result<Outcome> {
    let mut saved = None;
    let mut linux = false;
    if host.target.is_desktop() {
        let info: Info = host
            .client
            .get("/v1/info")
            .await
            .context("Couldn’t reach Codevisor Server.")?;
        updates.send_modify(|s| {
            s.name.clone_from(&info.name);
            s.desktop =
                crate::desktop_preview::Source::from_info(&host.client, &info).map(Into::into);
        });
        if !host.client.is_remote() && info.is_local_mac(host.client.base_url()) {
            return Err(Failure {
                message: "Codevisor doesn't show the desktop of the Mac it's running on.".into(),
                action: None,
            }
            .into());
        }
        linux = setup::supported(&info, host.client.is_remote());
        if !setup::advertises_sharing(&info) {
            if linux {
                return Ok(Outcome::CheckDesktop);
            }
            return Err(Failure {
                message: format!("{} has no desktop to share.", info.name),
                action: Some("Retry"),
            }
            .into());
        }
        if let (Some(store), Some(key)) = (&host.preferences, info.machine_id.as_deref())
            && let Some(machine) = store.load(key).await
        {
            if updates.borrow().switching.is_none() {
                saved.clone_from(&machine.saved.preferred_display_id);
            }
            updates.send_modify(|s| s.machine = Some(machine));
        }
    }
    let mut reply = match host.capabilities().await {
        Ok(reply) => reply,
        Err(error) if linux && setup::missing_route(&error) => return Ok(Outcome::CheckDesktop),
        Err(error) => return Err(error),
    };
    if linux && setup::unavailable(&reply) {
        return Ok(Outcome::CheckDesktop);
    }
    if !matches!(reply.status.as_str(), "available" | "busy") {
        return Err(refusal(&reply));
    }
    let is_vnc = reply.provider.as_deref() == Some("vnc");
    let previous = updates.borrow().previous_display().map(str::to_owned);
    let chosen = host
        .target
        .choose_display(&reply, [saved, preferred, previous])?;
    updates.send_modify(|s| {
        s.step = "Setting up video…";
        s.provider = if is_vnc { "VNC" } else { "v2" };
        s.selected.clone_from(&chosen);
        s.displays = std::mem::take(&mut reply.displays).into();
        s.unavailable = reply.unavailable.take().unwrap_or_default().into();
    });
    if is_vnc {
        let Some(display) = chosen else {
            return Err(Failure {
                message: "This machine has no desktop to share.".into(),
                action: Some("Retry"),
            }
            .into());
        };
        vnc::view(
            host,
            &display,
            reply.control_lease,
            commands,
            updates,
            pictures,
        )
        .await?;
    } else {
        native::view(host, reply, open, commands, updates, pictures).await?;
    }
    Ok(Outcome::Ended)
}
