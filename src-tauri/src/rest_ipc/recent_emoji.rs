use super::{exchange::ExchangeError, session};
use crate::{
    history::{AccountHistory, RecentEmoji},
    sessions::AccountSessions,
};
use tauri::{Manager, ResourceId, Runtime, Webview};

#[tauri::command]
pub(crate) async fn read_recent_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Vec<RecentEmoji>, ExchangeError> {
    let owner = session(&webview, rid)?;
    let mut entries = owner
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_recent_emoji,
        )
        .await?;
    // A second window can reopen while the deletion is waiting for a writer.
    if let Some(state) = owner.http.emoji_state() {
        let missing = state.missing.lock().unwrap();
        entries
            .retain(|entry| !matches!(entry, RecentEmoji::Custom {id, ..} if missing.contains(id)));
    }
    Ok(entries)
}

#[tauri::command]
pub(crate) async fn remember_recent_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    choice: RecentEmoji,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.remember_recent_emoji(&choice)
        })
        .await
}
