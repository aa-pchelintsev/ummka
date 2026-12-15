//! WebKitGTK composites fractional wheel offsets even when DOM scrollTop is integral.
use gtk::{gdk, glib::Propagation, prelude::*};
use std::cell::Cell;

pub(crate) fn install(view: &webkit2gtk::WebView) {
    let remainder = Cell::new(0.0);
    view.connect_scroll_event(move |view, event| {
        let (x, y) = event.delta();
        if event.direction() != gdk::ScrollDirection::Smooth
            || event.is_stop()
            || x != 0.0
            || y == 0.0
            || event
                .state()
                .intersects(gtk::accelerator_get_default_mod_mask())
            || event.source_device().map(|d| d.source()) != Some(gdk::InputSource::Mouse)
        {
            return Propagation::Proceed;
        }

        let Some(ticks) =
            aligned_ticks(y, view.allocated_height(), view.scale_factor(), &remainder)
        else {
            return Propagation::Proceed;
        };

        // Dispatch a copy once. Its aligned delta passes through this handler unchanged.
        if ticks != 0.0 {
            let mut aligned = event.clone();
            aligned.as_mut().delta_y = ticks;
            view.event(&aligned);
        }
        Propagation::Stop
    });
}

fn aligned_ticks(ticks: f64, height: i32, scale: i32, remainder: &Cell<f64>) -> Option<f64> {
    // WebKitGTK 2.52, Scrollbar::pixelsPerLineStep and webkitWebViewBaseScrollEvent.
    // The line step uses the widget height before page zoom. Snap in surface pixels.
    let unit = f64::from(height).powf(2.0 / 3.0).trunc() * f64::from(scale);
    let pixels = ticks * unit;
    if unit <= 0.0 || !pixels.is_finite() || ticks == pixels.round() / unit {
        return None;
    }

    let total = pixels + remainder.get();
    remainder.set(total - total.round());
    Some(total.round() / unit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_distance_and_direction_without_reprocessing_the_copy() {
        let remainder = Cell::new(0.0);
        for expected in [152., 151., 152., 151., -152., -151., -152., -151.] {
            let ticks = 1.5 * f64::signum(expected);
            let aligned = aligned_ticks(ticks, 1030, 1, &remainder).unwrap();
            assert_eq!(aligned, expected / 101.);
            assert_eq!(aligned_ticks(aligned, 1030, 1, &remainder), None);
        }
        assert_eq!(remainder.get(), 0.0);
    }

    #[test]
    fn leaves_whole_surface_pixels_alone() {
        let remainder = Cell::new(0.0);
        for (ticks, height, scale) in [(1., 1030, 1), (1.5, 1040, 1), (1.5, 1030, 2)] {
            assert_eq!(aligned_ticks(ticks, height, scale, &remainder), None);
        }
        assert_eq!(aligned_ticks(1.25, 1030, 2, &remainder), Some(253. / 202.));
    }

    #[test]
    fn fine_wheel_motion_accumulates_and_reverses() {
        let remainder = Cell::new(0.0);
        let mut distance = 0.0;
        for i in 1..=200 {
            let ticks = if i <= 100 { 0.001 } else { -0.001 };
            let aligned = aligned_ticks(ticks, 1030, 1, &remainder).unwrap();
            distance += (aligned * 101.).round();
            let expected = i.min(200 - i) as f64 * 0.101;
            assert!((distance - expected).abs() <= 0.5);
        }
    }
}

#[cfg(test)]
mod desktop_check;
