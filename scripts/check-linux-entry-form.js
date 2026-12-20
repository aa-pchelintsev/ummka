// Run with GJS on the disposable desktop used for the installed package check.
imports.gi.versions.Atspi = "2.0";
imports.gi.versions.Gdk = "3.0";
const { Atspi, Gdk, Gio, GLib } = imports.gi;

function find(node, matches) {
  if (matches(node)) return node;
  for (let index = 0; index < node.get_child_count(); index++) {
    const child = node.get_child_at_index(index);
    const match = child && find(child, matches);
    if (match) return match;
  }
  return null;
}

function hasServerForm(frame) {
  return find(
    frame,
    (node) =>
      node.get_role() === Atspi.Role.FORM &&
      find(
        node,
        (input) =>
          input.get_name() === "Server address" &&
          input.get_state_set().contains(Atspi.StateType.EDITABLE),
      ) &&
      find(
        node,
        (button) =>
          button.get_role() === Atspi.Role.PUSH_BUTTON &&
          button.get_name() === "Continue",
      ),
  );
}

Atspi.init();
const pid = Number(ARGV[0]);
const desktop = Atspi.get_desktop(0);
const context = GLib.MainContext.default();
const atspiError = GLib.quark_from_string("atspi_error");

function waitFor(matches, description) {
  const deadline = GLib.get_monotonic_time() + 40_000_000;
  let lastReadError;
  while (GLib.get_monotonic_time() < deadline) {
    while (context.pending() && GLib.get_monotonic_time() < deadline) {
      context.iteration(false);
    }
    try {
      for (let index = 0; index < desktop.get_child_count(); index++) {
        const app = desktop.get_child_at_index(index);
        if (!app || app.get_process_id() !== pid) continue;
        const match = find(app, matches);
        if (match) return match;
      }
    } catch (error) {
      // WebKit can replace the accessibility tree during a synchronous call.
      if (!(error instanceof GLib.Error && error.domain === atspiError))
        throw error;
      lastReadError = error;
    }
    GLib.usleep(100_000);
  }
  throw new Error(`The installed package did not display ${description}`, {
    cause: lastReadError,
  });
}

function control(role, name) {
  return waitFor(
    (node) =>
      node.get_role() === role &&
      node.get_name() === name &&
      node.get_state_set().contains(Atspi.StateType.SHOWING),
    name,
  );
}

function hasText(node, text) {
  return (
    node.get_name() === text ||
    (node.get_text_iface() &&
      Atspi.Text.prototype.get_text.call(node, 0, -1) === text)
  );
}

function enter(role, name, value) {
  if (!control(role, name).grab_focus())
    throw new Error(`Cannot focus ${name}`);
  const type = Gio.Subprocess.new(
    ["xdotool", "type", "--clearmodifiers", "--file", "-"],
    Gio.SubprocessFlags.STDIN_PIPE,
  );
  type.communicate_utf8(value, null);
  if (!type.get_successful()) throw new Error(`Cannot type into ${name}`);
  Gio.Subprocess.new(
    ["xdotool", "key", "Return"],
    Gio.SubprocessFlags.NONE,
  ).wait_check(null);
}

function key(chord) {
  Gio.Subprocess.new(
    ["xdotool", "key", "--clearmodifiers", chord],
    Gio.SubprocessFlags.NONE,
  ).wait_check(null);
}

function attachmentCard(name, state = Atspi.StateType.SHOWING) {
  return waitFor(
    (node) =>
      node.get_role() === Atspi.Role.PUSH_BUTTON &&
      node.get_name().startsWith(`Open attachment ${name}`) &&
      node.get_state_set().contains(state),
    `card for ${name}`,
  );
}

function showsCardPanels(root, node) {
  const r = node.get_extents(Atspi.CoordType.SCREEN);
  if (r.width < 2 || r.height < 2) return false;
  const column = Gdk.pixbuf_get_from_window(
    root,
    r.x + Math.floor(r.width / 2),
    r.y,
    1,
    r.height,
  );
  if (!column) return false;
  const pixels = column.get_pixels(),
    stride = column.get_rowstride();
  const top = Math.floor(r.height / 4) * stride,
    bottom = Math.floor((r.height * 3) / 4) * stride;
  return (
    pixels[top] > 200 &&
    pixels[top + 2] < 60 &&
    pixels[bottom] < 60 &&
    pixels[bottom + 2] > 195
  );
}

function showsCardThumbnail(root, tile) {
  let article = tile.get_parent();
  while (article && article.get_role() !== Atspi.Role.ARTICLE)
    article = article.get_parent();
  if (!article) return false;
  const post = article.get_extents(Atspi.CoordType.SCREEN);
  const image = tile.get_extents(Atspi.CoordType.SCREEN);
  const x = image.x + image.width,
    y = Math.max(0, post.y);
  const width = post.x + post.width - x,
    height = image.y - y;
  if (width <= 0 || height <= 0) return false;
  const area = Gdk.pixbuf_get_from_window(root, x, y, width, height);
  if (!area) return false;
  const data = area.get_pixels(),
    channels = area.get_n_channels(),
    stride = area.get_rowstride();
  // The wide red/blue striped PNG is purple when fitted into the right thumbnail.
  for (let row = 0; row < area.height; row++) {
    let run = 0;
    for (let col = 0; col < area.width; col++) {
      const i = row * stride + col * channels;
      run =
        data[i] > 90 &&
        data[i] < 165 &&
        data[i + 1] < 40 &&
        data[i + 2] > 90 &&
        data[i + 2] < 165
          ? run + 1
          : 0;
      if (run >= 20) return true;
    }
  }
  return false;
}

function readPdf(name, online) {
  // A taller gallery can push the PDF above the viewport on offline restart.
  const tile = attachmentCard(name, Atspi.StateType.VISIBLE);
  if (!tile.grab_focus()) throw new Error(`Cannot focus ${name}`);
  attachmentCard(name);
  key("Return");
  if (online) {
    // The viewer may already have the original from an earlier opening.
    const action = waitFor(
      (node) =>
        node.get_name() === `Pages of “${name}”` ||
        (node.get_role() === Atspi.Role.PUSH_BUTTON &&
          node.get_name() === "Get file"),
      `reader or download action for ${name}`,
    );
    if (action.get_name() === "Get file") action.do_action(0);
  }
  return waitFor(
    (node) =>
      node.get_name() === `Pages of “${name}”` &&
      node.get_state_set().contains(Atspi.StateType.SHOWING),
    `pages of ${name}`,
  );
}

function saveOriginal(name, destination, action = "Save file…") {
  enabledButton(action).do_action(0);
  control(Atspi.Role.PUSH_BUTTON, "Save");
  const filename = waitFor(
    (node) => node.get_editable_text_iface() && hasText(node, name),
    "the proposed GTK filename",
  );
  if (!filename.grab_focus()) throw new Error("Cannot focus the GTK filename");
  key("ctrl+l");
  key("ctrl+a");
  Gio.Subprocess.new(
    ["xdotool", "type", "--clearmodifiers", destination],
    Gio.SubprocessFlags.NONE,
  ).wait_check(null);
  waitFor(
    (node) => node.get_editable_text_iface() && hasText(node, destination),
    "the selected destination",
  );
  key("Return");
  waitFor(
    () => GLib.file_test(destination, GLib.FileTest.IS_REGULAR),
    "saved original",
  );
  // The file can appear before the window manager returns keyboard input to Ummka.
  waitFor(
    (node) =>
      node.get_role() === Atspi.Role.FRAME &&
      node.get_name() === "Ummka" &&
      node.get_state_set().contains(Atspi.StateType.ACTIVE),
    "the active Ummka window after saving",
  );
  enabledButton(action);
}

function enabledButton(action) {
  return waitFor((node) => {
    if (
      node.get_role() !== Atspi.Role.PUSH_BUTTON ||
      node.get_name() !== action
    )
      return false;
    const state = node.get_state_set();
    return (
      state.contains(Atspi.StateType.SHOWING) &&
      state.contains(Atspi.StateType.SENSITIVE) &&
      state.contains(Atspi.StateType.ENABLED)
    );
  }, action);
}

function pdfZoom(percent) {
  return control(Atspi.Role.PUSH_BUTTON, `Zoom ${percent} %, Fit to width`);
}

function pdfPage(page) {
  const count = `${page} of 5`;
  return waitFor(
    (node) =>
      node.get_role() === Atspi.Role.STATUS_BAR &&
      find(
        node,
        (child) => hasText(child, count) || hasText(child, `Page ${count}`),
      ),
    `current page ${count}`,
  );
}

function pagePixelMatches(rect, across, down, red, green, blue) {
  const root = Gdk.get_default_root_window();
  const x = Math.round(rect.x + rect.width * across);
  const y = Math.round(rect.y + rect.height * down);
  if (x < 0 || y < 0 || x >= root.get_width() || y >= root.get_height())
    return false;
  const pixel = Gdk.pixbuf_get_from_window(root, x, y, 1, 1)?.get_pixels();
  return pixel && pixel[0] === red && pixel[1] === green && pixel[2] === blue;
}

function checkRotatedPage() {
  const sheet = (node) => node.get_name() === "Page 2 of 5";
  const page = waitFor(sheet, "the rotated sheet");
  const bounds = (node) => node.get_extents(Atspi.CoordType.SCREEN);
  const before = bounds(page);
  const document = control(Atspi.Role.DOCUMENT_FRAME, "Pages of “roadmap.pdf”");
  if (!document.grab_focus()) throw new Error("Cannot focus the PDF document");
  key("Down");
  waitFor((node) => {
    if (!sheet(node)) return false;
    const rect = bounds(node);
    if (rect.y >= before.y) return false;
    // The rotated 200 × 300 sheet has a blue square centered at (160, 110).
    return pagePixelMatches(rect, 160 / 200, 110 / 300, 0, 0, 255);
  }, "the blue marker on the scrolled, zoomed page");
}

function closeAttachment(name) {
  key("Escape");
  waitFor(
    (node) =>
      node.get_role() === Atspi.Role.PUSH_BUTTON &&
      node.get_name().startsWith(`Open attachment ${name}`) &&
      node.get_state_set().contains(Atspi.StateType.FOCUSED),
    `return to card for ${name}`,
  );
}

function renderedPhoto(name) {
  const showsPhoto = (node) => {
    if (node.get_role() !== Atspi.Role.DIALOG || node.get_name() !== name)
      return false;
    const rect = node.get_extents(Atspi.CoordType.SCREEN);
    const sample = Gdk.pixbuf_get_from_window(
      Gdk.get_default_root_window(),
      rect.x + Math.floor(rect.width / 2) - 48,
      rect.y + Math.floor(rect.height / 2) - 80,
      96,
      200,
    );
    if (!sample) return false;
    const pixels = sample.get_pixels(),
      stride = sample.get_rowstride(),
      channels = sample.get_n_channels();
    let redBand = false;
    for (let y = 0; y < sample.get_height(); y++) {
      const row = y * stride;
      if (name === "panorama.png") {
        // The preview retains these stripes. The 120px thumbnail blends them into purple.
        let stripes = 0;
        for (let x = 0; x < sample.get_width(); x++) {
          const i = row + x * channels;
          const red = pixels[i] > 200 && pixels[i + 2] < 60;
          const blue = pixels[i + 2] > 200 && pixels[i] < 60;
          if (stripes % 2 === 0 ? red : blue) stripes++;
          if (stripes === 4) return true;
        }
      } else if (name === "two-frames.gif") {
        // The first frame has red on the left and green on the right.
        const left = row + 32 * channels;
        const right = row + 64 * channels;
        if (
          pixels[left] > 200 &&
          pixels[left + 1] < 60 &&
          pixels[right] < 60 &&
          pixels[right + 1] > 190
        )
          return true;
      } else {
        const i = row + 48 * channels;
        if (pixels[i] > 200 && pixels[i + 1] < 50 && pixels[i + 2] < 60)
          redBand = true;
        if (
          redBand &&
          pixels[i] < 50 &&
          pixels[i + 1] < 70 &&
          pixels[i + 2] > 195
        )
          return true;
      }
    }
    return false;
  };
  const dialog = waitFor(showsPhoto, `the pixels of ${name}`);
  if (name === "two-frames.gif") {
    // Each frame lasts 100 ms. Sample across a full cycle.
    for (let i = 0; i < 6; i++) {
      GLib.usleep(40_000);
      if (!showsPhoto(dialog))
        throw new Error("The GIF did not stay on frame one");
    }
  }
}

switch (ARGV[1]) {
  case undefined:
    waitFor(
      (node) =>
        node.get_role() === Atspi.Role.FRAME &&
        node.get_process_id() === pid &&
        node.get_name() === "Ummka" &&
        hasServerForm(node),
      "the server connection form",
    );
    console.log("The packaged server connection form is ready.");
    break;
  case "sign-in": {
    const address = control(Atspi.Role.ENTRY, "Server address");
    if (!address.grab_focus()) throw new Error("Cannot focus the address");
    const height = () => address.get_extents(Atspi.CoordType.SCREEN).height;
    const initial = height();
    key("ctrl+equal");
    waitFor(() => height() > initial, "a larger server field at 110%");
    key("ctrl+0");
    waitFor(() => height() === initial, "the original server field at 100%");
    enter(Atspi.Role.ENTRY, "Server address", "https://lan:8065");
    control(Atspi.Role.PUSH_BUTTON, "Email or username");
    Gio.Subprocess.new(
      [
        "gio",
        "open",
        `ummka://lan:8065/preview/pl/${GLib.getenv("PREVIEW_LINK_POST")}`,
      ],
      Gio.SubprocessFlags.NONE,
    ).wait_check(null);
    control(Atspi.Role.HEADING, "Sign in to open the message");
    if (!control(Atspi.Role.PUSH_BUTTON, "Don’t open this link").do_action(0))
      throw new Error("Cannot dismiss the incoming link");
    control(Atspi.Role.HEADING, "How would you like to sign in?");
    const method = control(Atspi.Role.PUSH_BUTTON, "Email or username");
    if (!method.do_action(0)) throw new Error("Cannot open the password form");
    enter(Atspi.Role.TEXT, "Email or username", "preview");
    enter(
      Atspi.Role.PASSWORD_TEXT,
      "Password",
      GLib.getenv("PREVIEW_PASSWORD"),
    );
    if (Gio.NetworkMonitor.get_default().get_network_available())
      throw new Error("The LAN fixture still has a default route");
    const retry = control(Atspi.Role.PUSH_BUTTON, "Retry");
    if (!retry.get_state_set().contains(Atspi.StateType.FOCUSED))
      throw new Error("The empty directory did not focus Retry");
    const [, attempts] = GLib.file_get_contents("/gate/teams.log");
    if (!new TextDecoder().decode(attempts).split("\n").includes("444"))
      throw new Error(
        "The installed account never attempted its first directory read",
      );
    if (GLib.unlink("/gate/closed") !== 0 || !retry.do_action(0))
      throw new Error(
        "Cannot reopen the directory endpoint and activate Retry",
      );
    control(Atspi.Role.PUSH_BUTTON, "Preview");
    control(Atspi.Role.PUSH_BUTTON, "Local team");
    break;
  }
  case "submit-before-close":
    enter(
      Atspi.Role.PASSWORD_TEXT,
      "Password",
      GLib.getenv("PREVIEW_PASSWORD"),
    );
    break;
  case "history-handoff-close":
  case "history-reset-close":
  case "history-reset": {
    const method = control(Atspi.Role.PUSH_BUTTON, "Email or username");
    if (!method.do_action(0)) throw new Error("Cannot reopen password sign-in");
    enter(Atspi.Role.TEXT, "Email or username", "preview");
    if (ARGV[1] === "history-handoff-close") {
      control(Atspi.Role.PASSWORD_TEXT, "Password");
      break;
    }
    const submit = () =>
      enter(
        Atspi.Role.PASSWORD_TEXT,
        "Password",
        GLib.getenv("PREVIEW_PASSWORD"),
      );
    submit();
    control(Atspi.Role.PUSH_BUTTON, "Delete and sign in");
    const cancel = control(Atspi.Role.PUSH_BUTTON, "Cancel");
    if (!cancel.get_state_set().contains(Atspi.StateType.FOCUSED))
      throw new Error("Cancel did not receive focus on the reset screen");
    if (ARGV[1] === "history-reset-close") break;
    Gio.Subprocess.new(
      ["xdotool", "key", "Escape"],
      Gio.SubprocessFlags.NONE,
    ).wait_check(null);
    const field = control(Atspi.Role.TEXT, "Email or username");
    if (Atspi.Text.prototype.get_text.call(field, 0, -1) !== "preview")
      throw new Error("Reset cancellation lost the login");
    const password = control(Atspi.Role.PASSWORD_TEXT, "Password");
    if (Atspi.Text.prototype.get_text.call(password, 0, -1) !== "")
      throw new Error("Reset cancellation retained the password");
    submit();
    const confirm = control(Atspi.Role.PUSH_BUTTON, "Delete and sign in");
    const successfulLogins = () => {
      const [, log] = GLib.file_get_contents("/gate/logins.log");
      return new TextDecoder()
        .decode(log)
        .split("\n")
        .filter((status) => status === "200").length;
    };
    const issued = successfulLogins();
    if (!issued || !confirm.do_action(0))
      throw new Error("Cannot confirm reset");
    waitFor(
      (node) =>
        (node.get_role() === Atspi.Role.PUSH_BUTTON &&
          node.get_name() === "Preview") ||
        (node.get_role() === Atspi.Role.LANDMARK &&
          node.get_name() === "Town Square"),
      "the authenticated account after reset",
    );
    if (successfulLogins() !== issued)
      throw new Error("Reset requested another server login");
    break;
  }
  case "saved-teams":
    control(Atspi.Role.PUSH_BUTTON, "Preview");
    control(Atspi.Role.PUSH_BUTTON, "Local team");
    waitFor(
      (node) =>
        node.get_role() === Atspi.Role.STATUS_BAR &&
        node.get_state_set().contains(Atspi.StateType.SHOWING) &&
        node.get_text_iface() &&
        Atspi.Text.prototype.get_text.call(node, 0, -1) ===
          "You’re offline. Showing saved teams.",
      "the offline notice for the saved team list",
    );
    break;
  case "choose-team":
    if (!control(Atspi.Role.PUSH_BUTTON, "Preview").do_action(0))
      throw new Error("Cannot choose the preview team");
    control(Atspi.Role.LANDMARK, "Town Square");
    break;
  case "file-source": {
    imports.gi.versions.Gtk = "3.0";
    const { Gtk } = imports.gi;
    Gtk.init(null);
    const window = new Gtk.Window({ title: "Test file selection" });
    const button = new Gtk.Button({
      label: "Drag files",
      width_request: 140,
      height_request: 65,
    });
    window.add(button);
    button.drag_source_set(
      Gdk.ModifierType.BUTTON1_MASK,
      [Gtk.TargetEntry.new("text/uri-list", 0, 1)],
      Gdk.DragAction.COPY,
    );
    const [mode, marker, ...paths] = ARGV.slice(2);
    // The target reads URIs during hover. Keep the source alive until GTK
    // completes the drop or cancels the rejected web link.
    button.connect("drag-end", () => {
      GLib.file_set_contents(marker + ".ended", "done");
    });
    button.connect("drag-data-get", (_widget, _context, selection) => {
      if (mode === "web") {
        GLib.file_set_contents(marker + ".requested", "waiting");
        // Dispatch input while the synthetic selection owner is waiting for its reply.
        const loop = GLib.MainLoop.new(null, false);
        const deadline = GLib.get_monotonic_time() + 8_000_000;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
          if (
            !GLib.file_test(marker + ".reply", GLib.FileTest.EXISTS) &&
            GLib.get_monotonic_time() < deadline
          )
            return GLib.SOURCE_CONTINUE;
          loop.quit();
          return GLib.SOURCE_REMOVE;
        });
        loop.run();
      }
      selection.set_uris(
        mode === "web"
          ? ["https://example.test/guide"]
          : paths.map((path) => Gio.File.new_for_path(path).get_uri()),
      );
      GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        Gdk.Display.get_default().sync();
        GLib.file_set_contents(marker, "delivered");
        return GLib.SOURCE_REMOVE;
      });
    });
    window.move(15, 75);
    window.show_all();
    Gtk.main();
    break;
  }
  case "file-drop":
  case "file-drop-thread": {
    const thread = ARGV[1] === "file-drop-thread";
    if (thread) {
      const open = waitFor(
        (node) =>
          node.get_role() === Atspi.Role.PUSH_BUTTON &&
          node.get_name().startsWith("Open thread, 1 reply"),
        "the test message's thread",
      );
      if (!open.do_action(0)) throw new Error("Cannot open the thread");
    }
    const field = waitFor(
      (node) =>
        node.get_name().startsWith(thread ? "Reply in thread" : "Message #") &&
        node.get_state_set().contains(Atspi.StateType.EDITABLE),
      "the receiving composer",
    );
    if (!field.grab_focus()) throw new Error("Cannot focus the composer");
    const run = (...args) =>
      Gio.Subprocess.new(
        ["xdotool", ...args],
        Gio.SubprocessFlags.NONE,
      ).wait_check(null);
    // Earlier installed checks leave a real saved draft in this same profile.
    key("ctrl+a");
    run("type", "Keep this draft");
    waitFor(
      (node) =>
        node === field &&
        Atspi.Text.prototype.get_text.call(field, 0, -1) === "Keep this draft",
      "the source text before dropping files",
    );
    const other =
      thread &&
      waitFor(
        (node) =>
          node.get_name().startsWith("Message #") &&
          node.get_state_set().contains(Atspi.StateType.EDITABLE),
        "the neighboring channel editor",
      );
    if (other && !other.grab_focus())
      throw new Error("Cannot focus the neighboring editor");
    const directory = GLib.dir_make_tmp("ummka-file-drop-XXXXXX");
    const names = thread ? ["reply.txt"] : ["first photo.txt", "фото.txt"];
    const paths = names.map((name) => `${directory}/${name}`);
    for (const path of paths)
      GLib.file_set_contents(path, "Selected from the test desktop.");
    const marker = directory + "/selection";
    Gdk.init([]);
    const background = (rect) =>
      Array.from(
        Gdk.pixbuf_get_from_window(
          Gdk.get_default_root_window(),
          rect.x + rect.width - 18,
          rect.y + rect.height - 7,
          1,
          1,
        ).get_pixels(),
      ).join();
    const receipts = [
      marker,
      marker + ".requested",
      marker + ".reply",
      marker + ".ended",
    ];
    const drag = (mode, files) => {
      for (const receipt of receipts) GLib.unlink(receipt);
      const source = Gio.Subprocess.new(
        [
          "gjs",
          imports.system.programPath,
          "0",
          "file-source",
          mode,
          marker,
          ...files,
        ],
        Gio.SubprocessFlags.NONE,
      );
      try {
        const search = Gio.Subprocess.new(
          [
            "xdotool",
            "search",
            "--sync",
            "--onlyvisible",
            "--pid",
            source.get_identifier(),
            "--name",
            "^Test file selection$",
          ],
          Gio.SubprocessFlags.STDOUT_PIPE,
        );
        const [, id] = search.communicate_utf8(null, null);
        const rect = field.get_extents(Atspi.CoordType.SCREEN);
        const idleColor = background(rect);
        const x = String(rect.x + Math.floor(rect.width / 2));
        const y = String(rect.y - 60);
        run(
          "mousemove",
          "--window",
          id.trim(),
          "60",
          "30",
          "mousedown",
          "1",
          "mousemove",
          "--window",
          id.trim(),
          "85",
          "30",
          "sleep",
          "0.15",
          "mousemove",
          x,
          y,
          "sleep",
          "0.25",
        );
        if (mode === "web") {
          waitFor(
            () => GLib.file_test(marker + ".requested", GLib.FileTest.EXISTS),
            "the web link selection request",
          );
          if (background(rect) !== idleColor)
            throw new Error("Unclassified link highlighted the editor");
          GLib.file_set_contents(marker + ".reply", "reply");
          waitFor(
            () => GLib.file_test(marker, GLib.FileTest.EXISTS),
            "classification of the link before release",
          );
          for (let frame = 0; frame < 5; frame++) {
            GLib.usleep(50_000);
            if (background(rect) !== idleColor)
              throw new Error("A web link highlighted the editor");
          }
        } else if (mode === "files") {
          waitFor(
            () => background(rect) !== idleColor,
            "the local-file hover highlight",
          );
        }
        run("mouseup", "1");
        waitFor(
          () => GLib.file_test(marker, GLib.FileTest.EXISTS),
          "the drag source selection",
        );
        waitFor(
          () => GLib.file_test(marker + ".ended", GLib.FileTest.EXISTS),
          "the end of the GTK drag",
        );
      } finally {
        source.force_exit();
        source.wait(null);
      }
    };
    try {
      if (other) drag("web", []);
      drag("files", paths);
      for (const name of names) {
        const remove = (node) =>
          node.get_role() === Atspi.Role.PUSH_BUTTON &&
          node.get_name() === `Remove ${name}`;
        control(Atspi.Role.PUSH_BUTTON, `Remove ${name}`);
        if (other) {
          // The two composers live in separate subtrees below their common ancestor.
          const pane = (input, sibling) => {
            let subtree = input;
            while (
              subtree.get_parent() &&
              !find(subtree.get_parent(), (node) => node === sibling)
            ) {
              subtree = subtree.get_parent();
            }
            return subtree;
          };
          if (
            !find(pane(field, other), remove) ||
            find(pane(other, field), remove)
          )
            throw new Error(`${name} must belong only to the thread composer`);
        }
      }
      waitFor(
        (node) =>
          node === field &&
          node.get_state_set().contains(Atspi.StateType.FOCUSED),
        "focus in the receiving editor",
      );
      if (
        Atspi.Text.prototype.get_text.call(field, 0, -1) !== "Keep this draft"
      )
        throw new Error("Dropping files replaced the draft");
    } finally {
      for (const path of [...paths, ...receipts]) GLib.unlink(path);
      GLib.rmdir(directory);
    }
    break;
  }
  case "clipboard-edit":
  case "clipboard":
  case "clipboard-thread": {
    const thread = ARGV[1] === "clipboard-thread";
    if (thread) {
      const open = waitFor(
        (n) =>
          n.get_role() === Atspi.Role.PUSH_BUTTON &&
          n.get_name().startsWith("Open thread, 1 reply"),
        "the test thread",
      );
      if (!open.do_action(0)) throw new Error("Cannot open the thread");
    }
    if (ARGV[1] === "clipboard-edit") attachmentCard("roadmap.pdf");
    let field = waitFor(
      (n) =>
        n.get_name().startsWith(thread ? "Reply in thread" : "Message #") &&
        n.get_state_set().contains(Atspi.StateType.EDITABLE),
      "the receiving editor",
    );
    if (!field.grab_focus())
      throw new Error("Cannot focus the active composer");
    if (ARGV[1] === "clipboard-edit") {
      key("Up");
      field = waitFor(
        (n) =>
          n.get_name() === "Edit message" &&
          n.get_state_set().contains(Atspi.StateType.FOCUSED),
        "the edit field of our own post",
      );
      waitFor(
        (n) =>
          n.get_name() === "Attach a file" &&
          n.get_state_set().contains(Atspi.StateType.ENABLED) &&
          find(field.get_parent(), (item) => item === n),
        "attachments in the edit form",
      );
      key("ctrl+a");
    }
    // The channel and the thread can each contain an image with the same name.
    let composer = field.get_parent();
    while (composer && !find(composer, (n) => n.get_name() === "Attach a file"))
      composer = composer.get_parent();
    if (!composer)
      throw new Error("Cannot locate the active attachment controls");
    Gio.Subprocess.new(
      ["xdotool", "type", "Keep draft"],
      Gio.SubprocessFlags.NONE,
    ).wait_check(null);
    for (let n = 0; n < 5; n++) key("shift+Left");
    const selectedDraft = () => {
      const range = Atspi.Text.prototype.get_selection.call(field, 0);
      return range?.start_offset === 5 && range.end_offset === 10;
    };
    waitFor(
      (n) => n === field && selectedDraft(),
      "the selected word before paste",
    );
    for (const mode of ["image", "html-image", "mixed"]) {
      const launch = Gio.SubprocessLauncher.new(
        Gio.SubprocessFlags.STDOUT_PIPE,
      );
      launch.setenv("UMMKA_TEST_CLIPBOARD", mode, true);
      const source = launch.spawnv([
        "/tmp/gtk-test",
        "rest_ipc::draft_files::tests::clipboard_owner",
        "--exact",
        "--ignored",
        "--nocapture",
      ]);
      try {
        const ready = Gio.DataInputStream.new(source.get_stdout_pipe());
        let line;
        do {
          [line] = ready.read_line_utf8(null);
          if (line === null)
            throw new Error("GTK clipboard owner exited before selection");
        } while (line !== "Clipboard selection ready");
        key("ctrl+v");
        const imageCount = () => {
          let count = 0;
          find(composer, (n) => {
            if (n.get_name() === "Remove image.png") count++;
            return false;
          });
          return count;
        };
        if (mode !== "mixed") {
          waitFor(
            (n) => n === field && imageCount() === (mode === "image" ? 1 : 2),
            "the pasted image in the attachment list",
          );
          if (
            Atspi.Text.prototype.get_text.call(field, 0, -1) !== "Keep draft" ||
            !selectedDraft()
          )
            throw new Error("Pasting the PNG changed the selected draft text");
        } else {
          waitFor(
            (n) =>
              n === field &&
              Atspi.Text.prototype.get_text.call(n, 0, -1) === "Keep Caption",
            "the pasted caption",
          );
          if (imageCount() !== 2)
            throw new Error("Pasting the caption also added an image");
        }
      } finally {
        source.force_exit();
        source.wait(null);
      }
    }
    if (ARGV[1] === "clipboard-edit") key("Escape");
    break;
  }
  case "queued-links": {
    const waiting = (node) =>
      hasText(
        node,
        "One more link is waiting. It’ll open when you select Close.",
      );
    const titles = [
      "This link can’t be opened",
      "Ummka can’t open this type of link yet",
    ];
    function closeNotice(withQueue, expected) {
      let received;
      waitFor((node) => {
        if (
          node.get_role() !== Atspi.Role.STATUS_BAR ||
          Boolean(find(node, waiting)) !== withQueue
        )
          return false;
        received = expected.find((title) =>
          find(node, (child) => hasText(child, title)),
        );
        if (!received) return false;
        // WebKit can replace the notice between lookup and activation.
        // Retry only while the same queue state and title are present.
        const button = find(
          node.get_parent(),
          (child) =>
            child.get_role() === Atspi.Role.PUSH_BUTTON &&
            child.get_name() === "Close" &&
            child.get_state_set().contains(Atspi.StateType.SHOWING) &&
            child.get_action_iface(),
        );
        return button?.do_action(0);
      }, "a distinct startup link notice with an actionable Close button");
      return received;
    }
    const received = closeNotice(true, titles);
    closeNotice(
      false,
      titles.filter((title) => title !== received),
    );
    break;
  }
  case "draft-gallery": {
    Gdk.init([]);
    const name = GLib.getenv("PREVIEW_DRAFT_PHOTO");
    const command = (...args) =>
      Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE).wait_check(null);
    function logLines(log) {
      const file = Gio.File.new_for_path(`/gate/${log}.log`);
      if (!file.query_exists(null)) return [];
      const [, body] = file.load_contents(null);
      return new TextDecoder().decode(body).split("\n").filter(Boolean);
    }
    const uploads = () =>
      logLines("uploads").filter((line) => /^2\d\d$/.test(line)).length;
    const previous = uploads();
    // Cold start can restore Town Square before the PDF permalink resolves.
    // Its paperclip would attach the photo to a draft we are about to leave.
    control(Atspi.Role.LANDMARK, "Link checks");
    waitFor(
      (node) => hasText(node, "PDF reading check"),
      "the linked PDF post",
    );
    const clip = enabledButton("Attach a file");
    if (!clip.grab_focus()) throw new Error("Cannot focus the paperclip");
    key("Return");
    control(Atspi.Role.PUSH_BUTTON, "Open");
    key("alt+Home");
    const file = waitFor(
      (node) =>
        node.get_role() === Atspi.Role.TABLE_CELL &&
        node.get_name() === name &&
        node.get_state_set().contains(Atspi.StateType.SHOWING),
      "the test photo in the GTK home folder",
    );
    GLib.file_set_contents("/gate/chooser-open", "");
    waitFor(
      () => GLib.file_test("/gate/upload-held", GLib.FileTest.EXISTS),
      "the held upload",
    );
    const cell = file.get_extents(Atspi.CoordType.SCREEN);
    command(
      "xdotool",
      "mousemove",
      String(cell.x + 12),
      String(cell.y + Math.floor(cell.height / 2)),
      "click",
      "1",
    );
    waitFor(
      () => file.get_state_set().contains(Atspi.StateType.SELECTED),
      "the selected photo in the GTK file chooser",
    );
    const open = enabledButton("Open");
    const buttonBounds = open.get_extents(Atspi.CoordType.SCREEN);
    command(
      "xdotool",
      "mousemove",
      String(buttonBounds.x + Math.floor(buttonBounds.width / 2)),
      String(buttonBounds.y + Math.floor(buttonBounds.height / 2)),
      "click",
      "1",
    );
    waitFor(
      (node) =>
        node.get_role() === Atspi.Role.APPLICATION &&
        !find(
          node,
          (child) =>
            child.get_role() === Atspi.Role.PUSH_BUTTON &&
            child.get_name() === "Open" &&
            child.get_state_set().contains(Atspi.StateType.SHOWING),
        ),
      "the GTK file chooser to close after opening the photo",
    );
    const button = control(Atspi.Role.PUSH_BUTTON, name);
    const root = Gdk.get_default_root_window();
    function screenshot(rect) {
      const { x, y, width, height } = rect;
      if (
        x < 0 ||
        y < 0 ||
        width <= 0 ||
        height <= 0 ||
        x + width > root.get_width() ||
        y + height > root.get_height()
      )
        return null;
      return Gdk.pixbuf_get_from_window(root, x, y, width, height);
    }
    // In the oriented fixture blue is above yellow and red is above green.
    // Look for both pairs inside the same row of the tile or the central photo.
    function hasPhoto(pix) {
      const width = pix.get_width(),
        height = pix.get_height();
      const pixels = pix.get_pixels(),
        stride = pix.get_rowstride(),
        channels = pix.get_n_channels();
      let upper = false;
      for (let y = 0; y < height; y++) {
        let blue = false,
          yellow = false;
        for (let x = 0; x < width; x++) {
          const i = y * stride + x * channels;
          const r = pixels[i],
            g = pixels[i + 1],
            b = pixels[i + 2];
          if (r < 50 && g < 75 && b > 165) blue = true;
          if (blue && r > 165 && g < 65 && b < 90) upper = true;
          if (r > 190 && g > 180 && b < 145) yellow = true;
          if (upper && yellow && r < 65 && g > 145 && b < 50) return true;
        }
      }
      return false;
    }
    // The test desktop uses a 1x scale. Match only the 34px image slot
    // inside the tile border and padding, never the surrounding gallery.
    function thumbnail(pix) {
      if (!pix || pix.get_width() < 44 || pix.get_height() < 44) return null;
      return pix.new_subpixbuf(10, 10, 34, 34);
    }
    // Focus can return before WebKit repaints the tile. Require the muted
    // image icon on a light background, not just the absence of the photo.
    function hasImageIcon(pix) {
      const pixels = pix.get_pixels();
      const stride = pix.get_rowstride();
      const channels = pix.get_n_channels();
      let background = 0,
        icon = 0;
      for (let y = 0; y < 34; y++) {
        for (let x = 0; x < 34; x++) {
          const i = y * stride + x * channels;
          const r = pixels[i],
            g = pixels[i + 1],
            b = pixels[i + 2];
          const light = Math.max(r, g, b),
            dark = Math.min(r, g, b);
          if (light - dark > 100) return false;
          if (dark > 210) background++;
          if (light < 175 && x >= 9 && x < 25 && y >= 9 && y < 25) icon++;
        }
      }
      return background > 950 && icon >= 12;
    }
    const bounds = (node) => node.get_extents(Atspi.CoordType.SCREEN);
    waitFor(() => {
      const pix = thumbnail(screenshot(bounds(button.get_parent())));
      return pix && hasPhoto(pix);
    }, "the oriented local thumbnail");
    if (!button.grab_focus())
      throw new Error("Cannot focus the selected photo");
    key("Return");
    function gallery(width, capture) {
      const dialog = control(Atspi.Role.DIALOG, name);
      command(
        "xdotool",
        "getactivewindow",
        "windowmove",
        "0",
        "0",
        "windowsize",
        "--sync",
        String(width),
        "820",
      );
      waitFor(() => {
        const r = bounds(dialog);
        if (Math.abs(r.width - width) > 8) return false;
        const pix = screenshot({
          x: r.x + Math.floor(r.width / 2) - 48,
          y: r.y + Math.floor(r.height / 2) - 65,
          width: 96,
          height: 180,
        });
        return pix && hasPhoto(pix);
      }, `the oriented photo at width ${width}`);
      if (!capture) return;
      const r = bounds(dialog);
      Gdk.pixbuf_get_from_window(root, r.x, r.y, r.width, r.height).savev(
        `/gate/draft-gallery-${width}.png`,
        "png",
        [],
        [],
      );
    }
    gallery(1180, true);
    if (name.endsWith(".heic")) {
      // The HEIC check covers the local original while the upload is still held.
      GLib.file_set_contents("/gate/local-photo-visible", "");
      break;
    }
    const previousImages = logLines("draft-images").length;
    const newImages = () => logLines("draft-images").slice(previousImages);
    GLib.file_set_contents("/gate/local-gallery-open", "");
    GLib.file_set_contents("/gate/local-photo-visible", "");
    waitFor(() => uploads() > previous, "Mattermost accepting the upload");
    // Published thumbnails can finish during upload. Match the unique fixture
    // filename in Mattermost's Content-Disposition before taking the file ID.
    const uploadedThumbnail = () =>
      newImages()
        .filter((line) => line.endsWith(`filename*=UTF-8''${name}`))
        .map((line) =>
          /^\/api\/v4\/files\/([a-z0-9]{26})\/thumbnail 200 /.exec(line),
        )
        .find(Boolean);
    waitFor(
      uploadedThumbnail,
      "the composer requesting the uploaded file thumbnail",
    );
    const fileId = uploadedThumbnail()[1];
    const preview = `/api/v4/files/${fileId}/preview`;
    gallery(400, true);
    key("Escape");
    function checkTile(stage, matches) {
      const uploaded = control(Atspi.Role.PUSH_BUTTON, name);
      waitFor(() => {
        if (!uploaded.get_state_set().contains(Atspi.StateType.FOCUSED))
          return false;
        const pix = screenshot(bounds(uploaded.get_parent()));
        const slot = thumbnail(pix);
        if (!slot || !matches(slot)) return false;
        pix.savev(`/gate/draft-gallery-${stage}-400.png`, "png", [], []);
        return true;
      }, `the ${stage} uploaded tile`);
    }
    checkTile("ready", hasPhoto);
    if (GLib.unlink("/gate/local-gallery-open") !== 0)
      throw new Error("Cannot release the fixture preview");
    if (newImages().some((line) => line.startsWith(preview + " ")))
      throw new Error(
        "Open gallery requested the server preview before dismissal",
      );
    const deny = `/gate/deny-preview-${fileId}`;
    GLib.file_set_contents(deny, "");
    key("Return");
    waitFor(
      (node) =>
        hasText(node, "Couldn’t load the preview.") &&
        newImages().includes(`${preview} 403`),
      "the failed preview after HTTP 403",
    );
    key("Escape");
    checkTile("denied", hasImageIcon);
    if (GLib.unlink(deny) !== 0)
      throw new Error("Cannot restore preview access");

    const resumed = newImages().length;
    key("Return");
    gallery(400, false);
    waitFor(
      () => newImages().slice(resumed).includes(`${preview} 200`),
      "the reopened server preview",
    );
    key("Escape");
    checkTile("restored", hasPhoto);
    control(Atspi.Role.PUSH_BUTTON, `Remove ${name}`).do_action(0);
    break;
  }
  case "video": {
    const tile = attachmentCard("clip.mp4");
    if (!tile.grab_focus()) throw new Error("Cannot focus the video card");
    key("Return");
    control(Atspi.Role.COMBO_BOX, "Playback speed");
    Gdk.init([]);
    // The six-second H.264 fixture shows red, green and blue for two seconds each.
    function frame(channel, ready = () => true) {
      return waitFor((node) => {
        if (
          node.get_role() !== Atspi.Role.VIDEO ||
          node.get_name() !== "clip.mp4"
        )
          return false;
        const rect = node.get_extents(Atspi.CoordType.SCREEN);
        const sample = Gdk.pixbuf_get_from_window(
          Gdk.get_default_root_window(),
          rect.x + Math.floor(rect.width / 4),
          rect.y + Math.floor(rect.height / 4),
          1,
          1,
        );
        const rgb = sample?.get_pixels();
        return (
          rgb &&
          rgb[channel] > 170 &&
          rgb[(channel + 1) % 3] < 80 &&
          rgb[(channel + 2) % 3] < 80 &&
          ready()
        );
      }, [
        "red video frame",
        "green frame during playback",
        "blue frame and the requested paused position after seeking",
      ][channel]);
    }
    const rect = frame(0).get_extents(Atspi.CoordType.SCREEN);
    const hover = () =>
      Gio.Subprocess.new(
        [
          "xdotool",
          "mousemove",
          String(rect.x + Math.floor(rect.width / 2)),
          String(rect.y + rect.height - 18),
        ],
        Gio.SubprocessFlags.NONE,
      ).wait_check(null);
    hover();
    if (!control(Atspi.Role.PUSH_BUTTON, "Play").do_action(0))
      throw new Error("Cannot start the movie");
    frame(1);
    hover();
    if (!control(Atspi.Role.PUSH_BUTTON, "Pause").do_action(0))
      throw new Error("Cannot pause the movie");
    control(Atspi.Role.PUSH_BUTTON, "Play");
    frame(1);
    const slider = waitFor(
      (node) =>
        node.get_role() === Atspi.Role.SLIDER &&
        node.get_extents(Atspi.CoordType.SCREEN).width > 100,
      "the horizontal seek control",
    );
    const timeline = slider.get_extents(Atspi.CoordType.SCREEN);
    Gio.Subprocess.new(
      [
        "xdotool",
        "mousemove",
        String(timeline.x + Math.floor(timeline.width * 0.83)),
        String(timeline.y + Math.floor(timeline.height / 2)),
        "click",
        "1",
      ],
      Gio.SubprocessFlags.NONE,
    ).wait_check(null);
    const pausedAtTarget = () => {
      const current = slider.get_current_value();
      const fraction =
        (current - slider.get_minimum_value()) /
        (slider.get_maximum_value() - slider.get_minimum_value());
      const play = find(
        slider.get_application(),
        (n) =>
          n.get_role() === Atspi.Role.PUSH_BUTTON &&
          n.get_name() === "Play" &&
          n.get_state_set().contains(Atspi.StateType.SHOWING),
      );
      if (!play) throw new Error("Seeking resumed playback");
      return fraction > 0.75 && fraction < 0.92 ? current : null;
    };
    // The new video frame can reach the screen before AT-SPI reports the seek.
    let position;
    frame(2, () => {
      position = pausedAtTarget();
      return position !== null;
    });
    GLib.usleep(750_000);
    if (pausedAtTarget() !== position)
      throw new Error("Playback advanced after a paused seek");
    const neighbor = waitFor(
      (node) =>
        node.get_role() === Atspi.Role.PUSH_BUTTON &&
        ["Previous file", "Next file"].includes(node.get_name()) &&
        node.get_state_set().contains(Atspi.StateType.SHOWING),
      "the adjacent attachment",
    );
    const back =
      neighbor.get_name() === "Next file" ? "Previous file" : "Next file";
    if (!neighbor.do_action(0))
      throw new Error("Cannot open the adjacent photo");
    renderedPhoto("video-neighbor.jpg");
    if (!control(Atspi.Role.PUSH_BUTTON, back).do_action(0))
      throw new Error("Cannot return to the movie");
    control(Atspi.Role.COMBO_BOX, "Playback speed");
    frame(0);
    closeAttachment("clip.mp4");
    break;
  }
  case "card-image":
  case "card-image-thread":
  case "card-image-restored": {
    Gdk.init([]);
    const channel = ARGV[1] === "card-image";
    const revoke = ARGV[1] === "card-image-thread";
    const name = channel ? "Build report" : "Reply report";
    const capture = channel ? "channel" : revoke ? "thread" : "restored";
    const tile = control(Atspi.Role.PUSH_BUTTON, `Open image: ${name}`);
    const root = Gdk.get_default_root_window();
    waitFor(
      () => showsCardPanels(root, tile) && showsCardThumbnail(root, tile),
      "the inline JPEG panels and the separate striped PNG thumbnail",
    );
    if (!tile.grab_focus()) throw new Error("Cannot focus the card image");
    key("Return");
    const dialog = control(Atspi.Role.DIALOG, name);
    const photo = control(Atspi.Role.IMAGE, name);
    waitFor(
      () => showsCardPanels(root, photo),
      "the red and blue panels of the card image",
    );
    const r = dialog.get_extents(Atspi.CoordType.SCREEN);
    Gdk.pixbuf_get_from_window(root, r.x, r.y, r.width, r.height).savev(
      `/gate/card-view-${capture}.png`,
      "png",
      [],
      [],
    );
    if (revoke)
      saveOriginal(
        "image.jpg",
        "/tmp/saved-card-original.jpg",
        `Download ${name}`,
      );
    key("Escape");
    waitFor(
      (node) =>
        node.get_name() === `Open image: ${name}` &&
        node.get_state_set().contains(Atspi.StateType.FOCUSED),
      "focus on the card image",
    );
    if (revoke) {
      // Remove channel membership only after the installed viewer presents the image again.
      key("Return");
      control(Atspi.Role.IMAGE, name);
      GLib.file_set_contents("/gate/card-view-open", "open");
      waitFor((node) => {
        if (node.get_role() !== Atspi.Role.DOCUMENT_WEB) return false;
        return !find(
          node,
          (child) =>
            child.get_state_set().contains(Atspi.StateType.SHOWING) &&
            (child.get_name() === `Open image: ${name}` ||
              (child.get_name() === name &&
                [Atspi.Role.DIALOG, Atspi.Role.IMAGE].includes(
                  child.get_role(),
                ))),
        );
      }, "the open workspace after the private card and its viewer were removed");
    }
    break;
  }
  case "photo-gallery":
  case "photo-offline": {
    Gdk.init([]);
    const names = ["panorama.png", "panels.jpg", "two-frames.gif"];
    const isTile = (node, name) =>
      node.get_role() === Atspi.Role.PUSH_BUTTON &&
      node.get_name().startsWith(`Open attachment ${name}`);
    const gallery = waitFor(
      (node) =>
        node.get_role() === Atspi.Role.ARTICLE &&
        names.every((name) => find(node, (child) => isTile(child, name))),
      "the post with all three gallery tiles",
    );
    const tile = find(gallery, (node) =>
      names.some((name) => isTile(node, name)),
    );
    const first = names.find((name) => tile.get_name().includes(name));
    if (!tile.grab_focus()) throw new Error("Cannot focus the gallery tile");
    key("Return");
    const visit = (name) => {
      renderedPhoto(name);
      if (name === "two-frames.gif" && ARGV[1] === "photo-gallery")
        saveOriginal(name, "/tmp/saved-animation.gif", `Download ${name}`);
    };
    visit(first);
    // Upload order varies. Visit each remaining image exactly once.
    const visited = [first];
    while (visited.length < names.length) {
      control(Atspi.Role.PUSH_BUTTON, "Next image").do_action(0);
      const next = waitFor(
        (node) =>
          node.get_role() === Atspi.Role.DIALOG &&
          names.includes(node.get_name()) &&
          !visited.includes(node.get_name()),
        "the next gallery image",
      ).get_name();
      visit(next);
      visited.push(next);
    }
    for (const previous of visited.slice(0, -1).reverse()) {
      control(Atspi.Role.PUSH_BUTTON, "Previous image").do_action(0);
      renderedPhoto(previous);
    }
    closeAttachment(first);
    break;
  }
  case "pdf-card": {
    Gdk.init([]);
    readPdf("roadmap.pdf", true);
    pdfZoom(100);
    control(Atspi.Role.PUSH_BUTTON, "Next page").do_action(0);
    waitFor(
      (node) => hasText(node, "Polar page two"),
      "the rotated PDF page text",
    );
    pdfPage(2);
    key("ctrl+equal");
    pdfZoom(125);
    key("ctrl+minus");
    pdfZoom(100);
    key("ctrl+equal");
    pdfZoom(125);
    key("ctrl+0");
    pdfZoom(100);
    key("ctrl+equal");
    pdfZoom(125);
    checkRotatedPage();
    saveOriginal("roadmap.pdf", "/tmp/saved-roadmap.pdf");
    enabledButton("Save file…").do_action(0);
    control(Atspi.Role.PUSH_BUTTON, "Save");
    key("Escape");
    enabledButton("Save file…");
    pdfZoom(125);
    closeAttachment("roadmap.pdf");
    readPdf("roadmap.pdf", false);
    pdfZoom(125);
    pdfPage(2);
    closeAttachment("roadmap.pdf");
    const thread = waitFor(
      (node) =>
        node.get_role() === Atspi.Role.PUSH_BUTTON &&
        node.get_name().startsWith("Open thread, 1 reply"),
      "the PDF discussion",
    );
    thread.do_action(0);
    readPdf("checklist.pdf", true);
    waitFor(
      (node) => hasText(node, "This page has no text layer."),
      "scan description",
    );
    waitFor((node) => {
      if (node.get_name() !== "Page 1 of 1") return false;
      const rect = node.get_extents(Atspi.CoordType.SCREEN);
      // The top two quadrants of the scanned image have distinct gray levels.
      return (
        pagePixelMatches(rect, 0.25, 0.25, 40, 40, 40) &&
        pagePixelMatches(rect, 0.75, 0.25, 90, 90, 90)
      );
    }, "the scanned image in the thread reply");
    closeAttachment("checklist.pdf");
    break;
  }
  case "pdf-offline": {
    readPdf("roadmap.pdf", false);
    pdfZoom(100);
    pdfPage(1);
    waitFor(
      (node) => hasText(node, "Polar page one"),
      "first page after offline restart",
    );
    closeAttachment("roadmap.pdf");
    break;
  }
  case "documents": {
    function openDocument(name) {
      const tile = attachmentCard(name);
      if (!tile.grab_focus()) throw new Error(`Cannot focus ${name}`);
      key("Return");
      return control(Atspi.Role.DIALOG, name);
    }
    const csv = openDocument("quarter.csv");
    function cellWithText(node, value) {
      return (
        node.get_role() === Atspi.Role.TABLE_CELL &&
        find(node, (child) => hasText(child, value))
      );
    }
    waitFor(
      () => find(csv, (node) => cellWithText(node, "paid, in full")),
      "quoted CSV field",
    );
    waitFor(
      () => find(csv, (node) => cellWithText(node, "first line\nsecond line")),
      "multiline CSV field",
    );
    const source = waitFor(
      (node) =>
        node.get_name() === "Source" &&
        node.get_action_iface() &&
        node.get_state_set().contains(Atspi.StateType.SHOWING),
      "CSV source button",
    );
    if (!source.do_action(0))
      throw new Error("Cannot switch to the CSV source");
    waitFor(
      () =>
        find(
          csv,
          (node) =>
            node.get_text_iface() &&
            Atspi.Text.prototype.get_text
              .call(node, 0, -1)
              .includes('"paid, in full"'),
        ),
      "quoted CSV source",
    );
    saveOriginal(
      "quarter.csv",
      "/tmp/saved-quarter.csv",
      "Download quarter.csv",
    );
    closeAttachment("quarter.csv");

    const markdown = openDocument("guide.md");
    waitFor(
      () =>
        find(
          markdown,
          (node) =>
            node.get_role() === Atspi.Role.HEADING &&
            hasText(node, "Release guide"),
        ),
      "rendered Markdown heading",
    );
    waitFor(
      () => find(markdown, (node) => cellWithText(node, "Desktop")),
      "rendered Markdown table",
    );
    control(Atspi.Role.LINK, "Project guide");
    saveOriginal("guide.md", "/tmp/saved-guide.md", "Download guide.md");
    closeAttachment("guide.md");
    break;
  }
  case "external-links": {
    control(Atspi.Role.LANDMARK, "Link checks");
    waitFor(
      (node) =>
        node.get_role() === Atspi.Role.ARTICLE &&
        node.get_state_set().contains(Atspi.StateType.FOCUSED) &&
        find(node, (child) => hasText(child, "Link arrival text")),
      "the linked message",
    );
    break;
  }
  case "prepare-upgrade":
  case "verify-upgrade": {
    control(Atspi.Role.LANDMARK, "Link checks");
    waitFor((node) => hasText(node, "Link arrival text"), "the cached post");
    const editor = (node) =>
      node.get_name().startsWith("Message #") &&
      node.get_state_set().contains(Atspi.StateType.EDITABLE);
    const draft = "Draft before upgrade";
    if (ARGV[1] === "prepare-upgrade") {
      if (!waitFor(editor, "the composer").grab_focus())
        throw new Error("Cannot focus the composer");
      Gio.Subprocess.new(
        ["xdotool", "type", "--clearmodifiers", draft],
        Gio.SubprocessFlags.NONE,
      ).wait_check(null);
    }
    waitFor((node) => editor(node) && hasText(node, draft), "the unsent draft");
    break;
  }
  case "restore":
    control(Atspi.Role.LANDMARK, "Town Square");
    break;
  default:
    throw new Error("Unknown installed-package check");
}
