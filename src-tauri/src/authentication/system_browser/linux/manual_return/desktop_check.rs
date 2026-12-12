use super::*;
use std::process::Command;
use std::time::{Duration, Instant};
use webkit2gtk::{
    NavigationPolicyDecision, NavigationPolicyDecisionExt, PolicyDecisionExt, PolicyDecisionType,
    WebContext,
};

// Drive the compositor under Xvfb while WebKit and the clipboard service use GTK's main loop.
fn until(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(Instant::now() < deadline, "GTK action timed out");
        gtk::glib::MainContext::default().iteration(false);
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn input(actions: &str) {
    let mut child = Command::new("xdotool")
        .args(actions.split_whitespace())
        .spawn()
        .unwrap();
    until(|| child.try_wait().unwrap().is_some());
    assert!(child.wait().unwrap().success());
}

#[test]
#[ignore = "requires a dedicated X11 display, D-Bus and WebKitGTK"]
fn return_page_actions() {
    gtk::init().unwrap();
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(600, 300);
    window.move_(0, 0);
    let web = WebView::with_context(&WebContext::new_ephemeral());
    let complete = Url::parse("https://example.test:8065/team/signup/gitlab/complete").unwrap();
    protect_return_page(&web, &complete);
    window.add(&web);
    window.show_all();
    window.present();
    web.grab_focus();

    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    clipboard.set_text("fixture");
    web.load_html(
        r#"<title>Provider</title><input autofocus oninput="document.title = this.value">"#,
        Some("https://provider.example.test/login"),
    );
    until(|| !web.is_loading() && web.title().as_deref() == Some("Provider"));
    input("mousemove 40 18 click 1 key ctrl+v");
    until(|| web.title().as_deref() == Some("fixture"));

    let menu = Rc::new(Cell::new(false));
    web.connect_context_menu(gtk::glib::clone!(@strong menu => move |_, _, _, _| {
        menu.set(true);
        true
    }));
    let drag = Rc::new(Cell::new(false));
    web.connect_drag_begin(gtk::glib::clone!(@strong drag => move |_, _| drag.set(true)));
    let clicks = Rc::new(Cell::new(0));
    web.connect_decide_policy(
        gtk::glib::clone!(@strong clicks => move |_, decision, kind| {
            if kind != PolicyDecisionType::NavigationAction {
                return false;
            }
            let target = decision.downcast_ref::<NavigationPolicyDecision>()
                .and_then(|policy| policy.navigation_action())
                .and_then(|action| action.request())
                .and_then(|request| request.uri());
            if target.is_some_and(|s| s.ends_with("#selected")) {
                clicks.set(clicks.get() + 1);
                decision.ignore();
                return true;
            }
            false
        }),
    );
    // A visible child frame would take the first click and the first tab stop.
    web.load_html(
        r##"<title>Return</title><iframe srcdoc="<button>Child</button>"></iframe>
        <a style="display:block;width:300px;height:120px" href="#selected">Test link</a>"##,
        Some(complete.as_str()),
    );
    until(|| !web.is_loading() && web.title().as_deref() == Some("Return"));
    input("key Tab Return");
    until(|| clicks.get() == 1);
    input("mousemove 50 30 click 3 sleep 0.2 key Escape");
    input(
        "mousemove 50 30 mousedown 1 sleep 0.1 mousemove 90 40 sleep 0.1 mousemove 450 160 sleep 0.1 mouseup 1",
    );
    input("key ctrl+a ctrl+c ctrl+Insert mousemove 50 30 click 1");
    until(|| clicks.get() == 2);
    assert!(!menu.get());
    assert!(!drag.get());
    assert_eq!(clipboard.wait_for_text().as_deref(), Some("fixture"));
    assert!(!clipboard.wait_is_target_available(&gtk::gdk::Atom::intern("text/html")));
    window.close();
}
