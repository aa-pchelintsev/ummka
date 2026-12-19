// The worker is the only sender of Notify. Its reply and a NotificationClosed
// signal can arrive while that worker is blocked in GDBus. Read their order
// on the connection before dispatching either of them to the application.
use super::{PATH, SERVICE};
use gtk::{gio, glib};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

#[derive(Clone, Default)]
pub(super) struct Deliveries(Arc<AtomicU64>);

impl Deliveries {
    pub(super) fn confirmed(&self) -> u64 {
        self.0.load(Ordering::Acquire)
    }

    pub(super) fn listen(
        &self,
        bus: &gio::DBusConnection,
        receive: impl Fn(String, String, glib::Variant, u64) + Send + Sync + 'static,
    ) {
        // Request broadcast signals too. The filter below also receives actions
        // addressed directly to the client by the notification service.
        let broadcast = bus
            .subscribe_to_signal(
                Some(SERVICE),
                Some(SERVICE),
                None,
                Some(PATH),
                None,
                gio::DBusSignalFlags::NONE,
                |_| {},
            )
            .downgrade();
        let deliveries = self.clone();
        let pending = AtomicU32::new(0);
        bus.add_filter(move |_, message, incoming| {
            // Keep the subscription for the filter lifetime without retaining the bus.
            let _subscription = &broadcast;
            let at_service = || {
                message.path().as_deref() == Some(PATH)
                    && message.interface().as_deref() == Some(SERVICE)
            };
            match (incoming, message.message_type()) {
                (false, gio::DBusMessageType::MethodCall)
                    if at_service() && message.member().as_deref() == Some("Notify") =>
                {
                    pending.store(message.serial(), Ordering::Relaxed);
                }
                (true, gio::DBusMessageType::MethodReturn)
                    if message.reply_serial() != 0
                        && message.reply_serial() == pending.load(Ordering::Relaxed) =>
                {
                    pending.store(0, Ordering::Relaxed);
                    deliveries.0.fetch_add(1, Ordering::Release);
                }
                (true, gio::DBusMessageType::Signal) if at_service() => {
                    if let (Some(owner), Some(name), Some(body)) =
                        (message.sender(), message.member(), message.body())
                    {
                        receive(
                            owner.to_string(),
                            name.to_string(),
                            body,
                            deliveries.confirmed(),
                        );
                    }
                }
                _ => {}
            }
            Some(message.clone())
        });
    }
}
