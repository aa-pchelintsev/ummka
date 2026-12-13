// The installed preview runs inside a private D-Bus session without a desktop.
const { Gio, GLib } = imports.gi;
const name = "org.kde.StatusNotifierWatcher";
let host = ARGV[0] !== "late-host";
const service = Gio.DBusExportedObject.wrapJSObject(
  `<node><interface name="${name}">
  <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  <signal name="StatusNotifierHostRegistered"/>
  <method name="SetHost"><arg type="b" direction="in"/></method>
  <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
  </interface></node>`,
  {
    get IsStatusNotifierHostRegistered() {
      return host;
    },
    SetHost(value) {
      host = value;
      if (ARGV[0] === "late-host") {
        service.emit_signal("StatusNotifierHostRegistered", null);
        return;
      }
      service.emit_property_changed(
        "IsStatusNotifierHostRegistered",
        new GLib.Variant("b", value),
      );
    },
    RegisterStatusNotifierItemAsync([item], invocation) {
      print("pending " + item);
      if (ARGV[0] === "hold") return;
      invocation.return_value(null);
      print(item);
    },
  },
);
service.export(Gio.DBus.session, "/StatusNotifierWatcher");
Gio.bus_own_name_on_connection(
  Gio.DBus.session,
  name,
  Gio.BusNameOwnerFlags.NONE,
  () => print("ready"),
  () => imports.system.exit(1),
);
new GLib.MainLoop(null, false).run();
