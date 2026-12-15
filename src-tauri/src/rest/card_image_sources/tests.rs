use super::*;
use crate::{history::PostChange, native_http::NativeHttp, sessions::Account};
use serde_json::json;

#[cfg(target_os = "macos")]
mod signed;

const CHANNEL: &str = "Abc01234567890123456789012";
const POST: &str = "Def01234567890123456789012";
const NEIGHBOR: &str = "Qrs01234567890123456789012";
const FIRST: &str = "https://images.example.test/Превью.png?x=A+B&y=%2F";
const SECOND: &str = "/workspace/static/second.png";

fn wire() -> Value {
    json!({
        "id": POST,
        "channel_id": CHANNEL,
        "root_id": "Ghi01234567890123456789012",
        "update_at": 400,
        "delete_at": 0,
        "props": {
            "attachments": [
                {"title": "Release details", "image_url": "", "fields": []},
                null,
                {
                    "author_icon": FIRST, "thumb_url": SECOND, "image_url": FIRST,
                    "footer_icon": "/static/footer.png", "fields": [],
                },
                {"title": "Second", "image_url": SECOND, "fields": []},
            ]
        },
        "metadata": {
            "embeds": [{"type": "message_attachment"}],
            "images": {
                FIRST: {"width": 4, "height": 3},
                SECOND: {"width": 4},
                "/static/footer.png": {"width": -1, "height": 3},
            },
        }
    })
}

#[test]
fn signed_reply_keeps_the_projection_order_and_all_four_roles() {
    let bytes = serde_json::to_vec(&wire()).unwrap();
    let signed = post_images(&bytes, CHANNEL, POST, 400).unwrap();
    let cards = &signed.cards;
    assert_eq!(cards.len(), 3);
    assert!(cards[0].iter().all(Option::is_none));
    let role = |card, role| signed.at(CardImagePlace { card, role });
    for role_name in [CardImageRole::AuthorIcon, CardImageRole::Image] {
        let image = role(1usize, role_name).unwrap();
        assert_eq!(image.url, FIRST);
        assert_eq!(
            image.dimensions,
            Some(CardImageDimensions {
                width: 4,
                height: 3,
            })
        );
    }
    assert_eq!(role(1, CardImageRole::Thumbnail).unwrap().url, SECOND);
    assert_eq!(
        role(1, CardImageRole::FooterIcon).unwrap().url,
        "/static/footer.png"
    );
    assert_eq!(role(2, CardImageRole::Image).unwrap().url, SECOND);
    for (index, role_name) in [
        (1, CardImageRole::Thumbnail),
        (1, CardImageRole::FooterIcon),
        (2, CardImageRole::Image),
    ] {
        assert_eq!(role(index, role_name).unwrap().dimensions, None);
    }
    assert!(role(2, CardImageRole::AuthorIcon).is_none());
}

#[test]
fn rejects_a_wrong_deleted_or_different_version_post() {
    let mut item = wire();
    let check = |post: &Value, channel, id, update_at| {
        post_images(&serde_json::to_vec(post).unwrap(), channel, id, update_at)
            .err()
            .unwrap()
    };
    assert_eq!(
        check(&item, CHANNEL, CHANNEL, 400),
        CardImageError::UnexpectedPost
    );
    assert_eq!(
        check(&item, POST, POST, 400),
        CardImageError::UnexpectedPost
    );
    assert_eq!(
        check(&item, CHANNEL, POST, 401),
        CardImageError::VersionMismatch
    );
    item["delete_at"] = json!(500);
    assert_eq!(
        check(&item, CHANNEL, POST, 400),
        CardImageError::Unavailable
    );
}

#[test]
fn complete_plain_posts_supply_no_image_places() {
    let mut item = wire();
    item["metadata"] = json!({});
    let result = post_images(&serde_json::to_vec(&item).unwrap(), CHANNEL, POST, 400).unwrap();
    assert!(result.cards.is_empty());
}

async fn check_deletion(cached: bool, removed: &str, expected: Result<(), CardImageError>) {
    let directory = tempfile::tempdir().unwrap();
    let base = "https://chat.example.test";
    let user = "XYZ01234567890123456789012";
    let account = Account::new(base, user).unwrap();
    let mut writer = AccountHistory::open(directory.path(), &account).unwrap();
    let make_post = |id| {
        serde_json::from_value::<PostChange>(json!({
            "kind": "save", "id": id, "channelId": CHANNEL, "userId": user,
            "createAt": 1, "updateAt": 400, "editAt": 0, "type": "",
            "message": "Synthetic release", "hashtags": "", "isPinned": false,
        }))
        .unwrap()
    };
    let mut initial = vec![make_post(NEIGHBOR)];
    if cached {
        initial.push(make_post(POST));
    }
    let load = writer.begin_channel_load(CHANNEL).unwrap();
    writer.apply_channel_page(load, &initial).unwrap();

    let connection = RestConnection::with_client(base, || {
        NativeHttp::with_policy(move |builder| builder.no_proxy().tls_certs_only([]))
    })
    .unwrap();
    let window = Arc::new(CardImageWindow {
        connection: Arc::new(connection),
        history: Arc::new(AsyncMutex::new(
            AccountHistory::open(directory.path(), &account).unwrap(),
        )),
        channel_id: CHANNEL.into(),
        post_id: POST.into(),
        active: Mutex::default(),
    });
    let observed = window.observe(400).unwrap();
    let before = window.visibility().await.unwrap();
    assert_eq!(before.post_version, cached.then_some(400));
    let deletion_revision = before.deletion_revision;
    let membership_revision = before.membership_revision;
    // Supply a completed signed read. Both visibility reads use the file-backed store.
    let cards = post_images(&serde_json::to_vec(&wire()).unwrap(), CHANNEL, POST, 400).unwrap();
    let confirmation = std::future::ready(Ok(Arc::new(ConfirmedCardImages {
        visibility: before,
        cards,
    })))
    .boxed()
    .shared();
    *observed.confirmation.lock().unwrap() = Some(PendingConfirmation {
        ready: confirmation,
        expired: Default::default(),
    });
    let place = [CardImagePlace {
        card: 1,
        role: CardImageRole::Image,
    }];
    let selected = observed.select(&place).await.unwrap();
    assert_eq!(selected[0].as_ref().unwrap().url, FIRST);

    let load = writer.begin_channel_load(CHANNEL).unwrap();
    writer
        .apply_channel_page(
            load,
            &[PostChange::Remove {
                id: removed.into(),
                channel_id: CHANNEL.into(),
            }],
        )
        .unwrap();
    let current = window.visibility().await.unwrap();
    assert_ne!(deletion_revision, current.deletion_revision);
    assert_eq!(membership_revision, current.membership_revision);
    assert_eq!(
        current.post_version,
        (cached && removed != POST).then_some(400)
    );
    assert_eq!(
        observed
            .select(&place)
            .await
            .map(|images| assert_eq!(images, selected)),
        expected,
    );
}

#[tokio::test]
async fn cached_target_removal_is_definitive() {
    check_deletion(true, POST, Err(CardImageError::Unavailable)).await;
}

#[tokio::test]
async fn cached_target_survives_neighbor_removal() {
    check_deletion(true, NEIGHBOR, Ok(())).await;
}

#[tokio::test]
async fn cold_target_needs_reconfirmation_after_any_channel_removal() {
    check_deletion(false, POST, Err(CardImageError::Superseded)).await;
    check_deletion(false, NEIGHBOR, Err(CardImageError::Superseded)).await;
}

#[test]
fn inline_images_only_resolve_exact_keys_from_the_signed_post() {
    let mut post = wire();
    let url = "https://images.example.test/photo.png?width=128";
    let place = |href: &str| CardImagePlace {
        card: 0,
        role: CardImageRole::Markdown(Sha256::digest(href.as_bytes()).into()),
    };
    let encode = |post: &Value| serde_json::to_vec(post).unwrap();
    post["message"] = json!(format!("![First]({FIRST}) ![Photo]({url})"));
    let signed = post_images(&encode(&post), CHANNEL, POST, 400).unwrap();
    assert_eq!(signed.at(place(FIRST)).unwrap().url, FIRST);
    assert_eq!(signed.at(place(url)), None);
    assert_eq!(signed.at(place(&FIRST.replace("%2F", "/"))), None);

    post["metadata"]["embeds"] = json!([]);
    post["metadata"]["images"] = json!({url: {"width": 128, "height": 96}, FIRST: null});
    let signed = post_images(&encode(&post), CHANNEL, POST, 400).unwrap();
    assert!(signed.cards.is_empty());
    assert_eq!(signed.at(place(FIRST)), None);
    assert_eq!(signed.at(place(url)).unwrap().url, url);
    assert_eq!(
        signed.at(place(url)).unwrap().dimensions,
        Some(CardImageDimensions {
            width: 128,
            height: 96
        })
    );
    assert!(matches!(
        post_images(&encode(&post), CHANNEL, POST, 401),
        Err(CardImageError::VersionMismatch)
    ));
    assert!(serde_json::from_value::<CardImageRole>(json!({"markdown":url})).is_err());
    let digest: [u8; 32] = Sha256::digest(url.as_bytes()).into();
    assert_eq!(
        serde_json::from_value::<CardImageRole>(json!({"markdown":digest})).unwrap(),
        place(url).role
    );
}
