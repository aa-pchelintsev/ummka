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
    let start = complete
        .join("../../oauth/gitlab/mobile_login?redirect_to=fixture")
        .unwrap();
    protect_return_page(&web, &start, &complete);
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
    web.connect_context_menu(gtk::glib::clone!(
        #[strong]
        menu,
        move |_, _, _, _| {
            menu.set(true);
            true
        }
    ));
    let drag = Rc::new(Cell::new(false));
    web.connect_drag_begin(gtk::glib::clone!(
        #[strong]
        drag,
        move |_, _| drag.set(true)
    ));
    let selected = Rc::new(std::cell::RefCell::new(None));
    web.connect_decide_policy(gtk::glib::clone!(
        #[strong]
        selected,
        move |_, decision, kind| {
            if kind != PolicyDecisionType::NavigationAction {
                return false;
            }
            let Some(action) = decision
                .downcast_ref::<NavigationPolicyDecision>()
                .and_then(|policy| policy.navigation_action())
            else {
                return false;
            };
            if !action.is_user_gesture()
                || action.navigation_type() != webkit2gtk::NavigationType::LinkClicked
            {
                return false;
            }
            selected.replace(action.request().and_then(|request| request.uri()));
            decision.ignore();
            true
        }
    ));
    let expect_target = |target: &str| {
        until(|| selected.borrow().is_some());
        assert_eq!(selected.take().as_deref(), Some(target));
    };
    let link = complete.join("#selected").unwrap();
    // A visible child frame would take the first click and the first tab stop.
    web.load_html(
        r##"<title>Return</title><iframe srcdoc="<button>Child</button>"></iframe>
        <a style="display:block;width:300px;height:120px" href="#selected">Test link</a>"##,
        Some(complete.as_str()),
    );
    until(|| !web.is_loading() && web.title().as_deref() == Some("Return"));
    input("key Tab Return");
    expect_target(link.as_str());
    input("mousemove 50 30 click 3 sleep 0.2 key Escape");
    input(
        "mousemove 50 30 mousedown 1 sleep 0.1 mousemove 90 40 sleep 0.1 mousemove 450 160 sleep 0.1 mouseup 1",
    );
    input("key ctrl+a ctrl+c ctrl+Insert mousemove 50 30 click 1");
    expect_target(link.as_str());
    assert!(!menu.get());
    assert!(!drag.get());
    assert_eq!(clipboard.wait_for_text().as_deref(), Some("fixture"));
    assert!(!clipboard.wait_is_target_available(&gtk::gdk::Atom::intern("text/html")));
    // The initial allowlist refusal has the same back link as a failed exchange.
    // WebKit resolves the empty href to the current address before loading it.
    let site = "https://public.example.test/team";
    for (href, target) in [(site, site), ("", start.as_str())] {
        web.load_html(
            &format!(r#"<title>Refused</title><a href="{href}">Back</a>"#),
            Some(start.as_str()),
        );
        until(|| !web.is_loading() && web.title().as_deref() == Some("Refused"));
        input("key Tab Return");
        expect_target(target);
    }
    window.close();
}
