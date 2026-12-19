use super::FILE_NAME;
use crate::ipc_test::{LOCAL, invoke, sibling};
use serde_json::json;
use tauri::WebviewWindowBuilder;
use tauri::test::mock_builder;
use tauri::utils::config::AppDirectoriesOverride;

#[test]
fn only_local_main_can_open_and_change_the_private_registry() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("private-marker");
    let file = root.join(FILE_NAME);
    let mut context = crate::context();
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(root.clone()));
    let app = crate::build(mock_builder(), context).unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let main = window.as_ref();
    let sibling = sibling(main);
    let address = "https://chat.example.test/Team";
    let change = json!({"serverUrl": address});
    for (view, origin) in [(&sibling, LOCAL), (main, "https://remote.example.test/")] {
        for (command, body) in [
            ("list_installations", json!({})),
            ("read_installation_selection", json!({})),
            ("connect_installation", change.clone()),
            ("select_installation", change.clone()),
            ("remember_installation", change.clone()),
            ("forget_installation", change.clone()),
        ] {
            let error = invoke(view, command, origin, body).unwrap_err();
            assert!(error.as_str().unwrap().contains("not allowed"), "{error}");
        }
    }
    assert!(
        !file.exists(),
        "startup and rejected IPC must leave the registry unopened"
    );
    let list = || {
        invoke(main, "list_installations", LOCAL, json!({}))
            .map(|v| v.deserialize::<Vec<String>>().unwrap())
    };
    assert!(list().unwrap().is_empty());
    let selection = || {
        invoke(main, "read_installation_selection", LOCAL, json!({}))
            .map(|v| v.deserialize::<serde_json::Value>().unwrap())
    };
    assert_eq!(
        selection().unwrap(),
        json!({"installations": [], "selected": null})
    );
    assert!(list().unwrap().is_empty());
    assert!(
        !file.exists(),
        "reading must not create a first-run database"
    );
    for command in [
        "connect_installation",
        "remember_installation",
        "forget_installation",
        "select_installation",
    ] {
        let invalid = json!({"serverUrl": "https://private-marker@chat.example.test"});
        assert_eq!(
            invoke(main, command, LOCAL, invalid).unwrap_err(),
            "invalid_installation"
        );
    }
    assert!(list().unwrap().is_empty());
    invoke(main, "connect_installation", LOCAL, change.clone()).unwrap();
    assert_eq!(list().unwrap(), [address]);
    assert_eq!(
        selection().unwrap(),
        json!({"installations": [address], "selected": address})
    );
    assert_eq!(
        invoke(
            main,
            "select_installation",
            LOCAL,
            json!({"serverUrl":"https://unknown.example.test"})
        )
        .unwrap_err(),
        "unknown_installation"
    );
    invoke(main, "select_installation", LOCAL, change.clone()).unwrap();
    invoke(main, "forget_installation", LOCAL, change).unwrap();
    assert!(list().unwrap().is_empty());
    std::fs::remove_file(&file).unwrap();
    {
        let db = rusqlite::Connection::open(&file).unwrap();
        db.execute_batch("CREATE TABLE foreign_data(value TEXT); INSERT INTO foreign_data VALUES ('keep'); PRAGMA user_version = 3;").unwrap();
    }
    let before = std::fs::read(&file).unwrap();
    assert_eq!(list().unwrap_err(), "unsupported_schema");
    assert_eq!(selection().unwrap_err(), "unsupported_schema");
    assert_eq!(std::fs::read(&file).unwrap(), before);
    std::fs::remove_dir_all(&root).unwrap();
    std::fs::write(root, b"not a directory").unwrap();
    assert_eq!(list().unwrap_err(), "storage");
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires the built Linux frontend, tauri/custom-protocol and an isolated X11 desktop"]
fn parallel_installation_reads_in_wry() {
    use tauri::{Manager, Wry, webview::PageLoadEvent};

    assert!(
        !tauri::is_dev(),
        "run with --features tauri/custom-protocol"
    );
    let profile = tempfile::tempdir().unwrap();
    let mut context = crate::context();
    context.config_mut().identifier =
        format!("io.github.muxx.ummka.check.{}", uuid::Uuid::new_v4());
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(profile.path().into()));

    let (send, receive) = std::sync::mpsc::channel();
    let check = tauri::plugin::Builder::<Wry>::new("ipc-check")
        .on_page_load(|view, load| {
            if load.event() == PageLoadEvent::Finished && load.url().as_str() == LOCAL {
                view.eval(include_str!("linux_parallel_reads.js")).unwrap();
            }
        })
        .on_navigation(move |view, url| {
            if url.path() != "/ipc-result" {
                return url.as_str() == LOCAL;
            }
            send.send(
                url.query_pairs()
                    .find(|(k, _)| k == "result")
                    .map(|(_, v)| v.into_owned()),
            )
            .unwrap();
            view.app_handle().exit(0);
            false
        })
        .build();
    let builder = tauri::Builder::<Wry>::default().any_thread().plugin(check);
    crate::build(builder, context)
        .unwrap()
        .run_return(|_, _| {});
    assert_eq!(receive.try_recv().unwrap().as_deref(), Some("ok"));
}
