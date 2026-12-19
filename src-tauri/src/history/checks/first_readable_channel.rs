use super::{
    ALICE, account,
    posts::CHANNEL,
    windows::{apply, page},
};
use crate::history::{AccountHistory, HistoryError, WindowSource, windows::read::RECENT_ID};
use rusqlite::params;

const URL: &str = "https://history.example.test/selection";
const EMPTY: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const POST: &str = "pppppppppppppppppppppppppp";

#[test]
fn matches_latest_reads_in_sidebar_order_and_thread_mode() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let mut empty = page(WindowSource::Latest, &[]);
    empty.channel_id = EMPTY.into();
    empty.prev_post_id = Some(String::new());
    empty.next_post_id = Some(String::new());
    apply(&mut view, &empty)?;
    let mut historical = page(
        WindowSource::Focused {
            post_id: POST.into(),
            thread_root_id: None,
            thread_cutoff: 0,
        },
        &[(POST, 100)],
    );
    historical.next_post_id = Some("n".repeat(26));
    apply(&mut view, &historical)?;
    let candidates = vec!["x".repeat(26), CHANNEL.into(), EMPTY.into()];
    assert_eq!(
        view.first_readable_channel(&candidates, false)?.as_deref(),
        Some(EMPTY)
    );
    assert_eq!(view.first_readable_channel(&candidates, true)?, None);

    let latest = page(WindowSource::Latest, &[(POST, 100)]);
    apply(&mut view, &latest)?;
    for channels in [
        candidates.clone(),
        candidates.iter().rev().cloned().collect(),
        vec![],
    ] {
        let expected = channels
            .iter()
            .find(|id| {
                view.read_latest_window(id, false, 1)
                    .ok()
                    .flatten()
                    .is_some()
            })
            .cloned();
        assert_eq!(view.first_readable_channel(&channels, false)?, expected);
    }
    // A window can exist while its last post cannot be decoded.
    view.write(|tx| {
        tx.execute(
            "UPDATE history_post SET message=CAST(x'ff' AS TEXT) WHERE id=?1",
            [POST],
        )
    })?;
    assert!(view.read_latest_window(CHANNEL, false, 1).is_err());
    assert_eq!(
        view.first_readable_channel(&candidates, false)?.as_deref(),
        Some(EMPTY)
    );
    view.database.purge(&view.owner)?;
    assert_eq!(
        view.first_readable_channel(&candidates, false),
        Err(HistoryError::StaleOwner)
    );
    Ok(())
}

#[test]
fn recent_window_probe_uses_the_channel_and_mode_index() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let mut view = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    view.write(|tx| {
        tx.execute_batch(
            "WITH RECURSIVE s(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM s WHERE n<4096)
            INSERT INTO history_window(channel_id,collapsed,recent)
            SELECT printf('%026d',n/4),n%2,n%4<2 FROM s;
            ANALYZE;",
        )?;
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {RECENT_ID}"))?
            .query_map(params![CHANNEL, false], |row| row.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH history_window") && plan.contains("history_window_recent"),
            "{plan}"
        );
        Ok(())
    })?;
    Ok(())
}
