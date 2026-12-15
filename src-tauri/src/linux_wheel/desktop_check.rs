use super::*;
use gtk::glib::{
    MainContext, monotonic_time,
    translate::{IntoGlib, ToGlibPtr},
};
use std::time::{Duration, Instant};
use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebContext, WebView, WebViewExt};

fn wait_for(description: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(
            Instant::now() < deadline,
            "Timed out waiting for {description}"
        );
        MainContext::default().iteration(false);
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn wheel(view: &WebView, modifiers: gdk::ModifierType) {
    let window = view.window().unwrap();
    let pointer = window.display().default_seat().unwrap().pointer().unwrap();
    let mut event = gdk::Event::new(gdk::EventType::Scroll)
        .downcast::<gdk::EventScroll>()
        .unwrap();
    let fields = event.as_mut();
    // GDK takes ownership of the window reference when it frees the event.
    fields.window = window.to_glib_full();
    fields.time = (monotonic_time() / 1000) as u32;
    fields.x = 50.;
    fields.y = 100.;
    fields.direction = gdk::ScrollDirection::Smooth.into_glib();
    fields.delta_y = 1.5;
    fields.state = modifiers.into_glib();
    event.set_device(Some(&pointer));
    event.set_source_device(Some(&pointer));
    assert!(view.event(&event));
}

#[test]
#[ignore = "requires a dedicated X11 display, D-Bus and WebKitGTK"]
fn fractional_mouse_steps() {
    gtk::init().unwrap();
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(700, 1030);
    let view = WebView::with_context(&WebContext::new_ephemeral());
    WebViewExt::settings(&view)
        .unwrap()
        .set_hardware_acceleration_policy(HardwareAccelerationPolicy::Always);
    install(&view);
    window.add(&view);
    window.show_all();
    view.load_html(r#"<!doctype html>
        <style>body{margin:0;background:white}main{overflow:auto;height:750px}
        div{height:2500px;padding-top:400px}hr{height:1px;margin:0;border:0;background:black}</style>
        <main><div><hr></div></main>
        <script>document.addEventListener("wheel", e => {
            if (e.ctrlKey) e.preventDefault();
            document.title = (e.ctrlKey ? "Ctrl " : "") + e.deltaY;
        }, {passive:false})</script>"#, None);

    // DOM scrollTop rounds both 151.5 and 152 to 152. A one-pixel black line
    // stays black only when the compositor places it on an integral row.
    let line_at = |y| {
        let sample = view.window().unwrap().pixbuf(50, y - 1, 1, 3).unwrap();
        let stride = sample.rowstride() as usize;
        let pixels = sample.read_pixel_bytes();
        pixels[0] > 240 && pixels[stride] < 15 && pixels[stride * 2] > 240
    };
    wait_for("initial line", || !view.is_loading() && line_at(400));
    for (delta, y) in [("152", 248), ("151", 97)] {
        wheel(&view, gdk::ModifierType::empty());
        wait_for(delta, || {
            view.title().as_deref() == Some(delta) && line_at(y)
        });
    }
    wheel(&view, gdk::ModifierType::CONTROL_MASK);
    wait_for("original Ctrl delta", || {
        view.title().as_deref() == Some("Ctrl 151.5")
    });
}
