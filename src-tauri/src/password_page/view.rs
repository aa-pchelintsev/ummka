use super::{Appearance, Language, LoginIdentifier, OpenError, Presentation};
use crate::authentication::{
    AuthError, Revocation, SignInError,
    form::{PasswordForm, PasswordFormError, PasswordResult, PasswordStage},
};
use gtk::{Align, Box as GtkBox, Button, Entry, Label, Orientation, atk, gdk, glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
};
use tokio::sync::oneshot;

type Outcome = super::Outcome<Arc<crate::authentication::history_reset::PendingReset>>;

fn label(text: &str) -> Label {
    Label::builder()
        .label(text)
        .xalign(0.0)
        .wrap(true)
        .wrap_mode(gtk::pango::WrapMode::WordChar)
        .max_width_chars(32)
        .build()
}

fn error_label() -> Label {
    let message = label("");
    message.set_no_show_all(true);
    message.style_context().add_class("password-error");
    if let Some(node) = message.accessible() {
        node.set_role(atk::Role::Alert);
    }
    message
}

fn apply_widget_theme(widget: &gtk::Widget, theme: &gtk::CssProvider) {
    widget
        .style_context()
        .add_provider(theme, gtk::STYLE_PROVIDER_PRIORITY_SETTINGS + 1);
    if let Some(container) = widget.downcast_ref::<gtk::Container>() {
        container.forall(|child| apply_widget_theme(child, theme));
    }
}

fn field(parent: &GtkBox, name: &str, purpose: gtk::InputPurpose) -> (Entry, Label) {
    let entry = Entry::builder()
        .input_purpose(purpose)
        .height_request(44)
        .build();
    let caption = label(name);
    caption.set_mnemonic_widget(Some(&entry));
    if let Some(node) = entry.accessible() {
        node.set_name(name);
    }
    parent.add(&caption);
    parent.add(&entry);
    let error = error_label();
    parent.add(&error);
    (entry, error)
}

pub(super) struct Page {
    pub(super) root: gtk::EventBox,
    language: Language,
    initial_message: Option<String>,
    form: Arc<PasswordForm>,
    ldap_only: bool,
    back: Button,
    // GTK 3 widgets hold weak references to their event controllers.
    _focus_input: (gtk::EventControllerKey, gtk::GestureMultiPress),
    title: Label,
    password_fields: GtkBox,
    login: Entry,
    password: Entry,
    reveal: gtk::CheckButton,
    second_fields: GtkBox,
    who: Label,
    code: Entry,
    error: Label,
    login_error: Label,
    password_error: Label,
    code_error: Label,
    described: RefCell<Option<(Entry, Label)>>,
    busy: Cell<bool>,
    cancel: Button,
    submit: Button,
    action: gtk::Stack,
    idle: Label,
    progress: Label,
    spinner: gtk::Spinner,
    done: RefCell<Option<oneshot::Sender<Outcome>>>,
}

impl Page {
    pub(super) fn new(
        p: Presentation,
        form: Arc<PasswordForm>,
        window: &gtk::ApplicationWindow,
    ) -> Result<Rc<Self>, OpenError> {
        let lang = p.language;
        let root = gtk::EventBox::new();
        root.set_widget_name("ummka-password-page");
        let style = root.style_context();
        if p.keyboard_navigation {
            style.add_class("keyboard-navigation");
        }
        let keys = gtk::EventControllerKey::new(window);
        keys.set_propagation_phase(gtk::PropagationPhase::Capture);
        keys.connect_key_pressed(move |_, key, _, _| {
            use gdk::keys::constants::{ISO_Left_Tab, KP_Tab, Tab};
            if [Tab, ISO_Left_Tab, KP_Tab].contains(&gdk::keys::Key::from(key)) {
                style.add_class("keyboard-navigation");
            }
            false
        });
        let press = gtk::GestureMultiPress::new(&root);
        press.set_button(0);
        press.set_propagation_phase(gtk::PropagationPhase::Capture);
        let style = root.style_context();
        press.connect_pressed(move |_, _, _, _| style.remove_class("keyboard-navigation"));
        let body = GtkBox::new(Orientation::Vertical, 4);
        root.add(&body);
        let bar = GtkBox::builder()
            .spacing(12)
            .margin_start(12)
            .margin_top(6)
            .build();
        let back = Button::from_icon_name(Some("go-previous-symbolic"), gtk::IconSize::Button);
        back.set_relief(gtk::ReliefStyle::None);
        let back_label = lang.text("Back", "Назад");
        back.set_tooltip_text(Some(back_label));
        if let Some(node) = back.accessible() {
            node.set_name(back_label);
        }
        bar.add(&back);
        static ART: std::sync::OnceLock<Result<(), glib::Error>> = std::sync::OnceLock::new();
        ART.get_or_init(|| gtk::gio::resources_register_include!("entry.gresource"))
            .as_ref()
            .map_err(|_| OpenError::Unavailable)?;
        let mark = gtk::Image::new();
        mark.set_size_request(81, 24);
        mark.set_valign(Align::Center);
        mark.style_context().add_class("password-brand");
        bar.add(&mark);
        body.pack_start(&bar, false, false, 0);

        let scroll = gtk::ScrolledWindow::builder()
            .hscrollbar_policy(gtk::PolicyType::External)
            .build();
        let card = gtk::EventBox::builder()
            .halign(Align::Center)
            .valign(Align::Center)
            .margin_top(16)
            .margin_bottom(16)
            .build();
        let fit = |width: i32| (width - 48).clamp(1, 440);
        card.set_width_request(fit(window.size().0));
        let on_resize = window.connect_configure_event(glib::clone!(
            #[weak]
            card,
            #[upgrade_or]
            false,
            move |w, _| {
                let width = fit(w.size().0);
                if card.width_request() != width {
                    card.set_width_request(width);
                }
                false
            }
        ));
        let handler = RefCell::new(Some(on_resize));
        root.connect_destroy(glib::clone!(
            #[weak]
            window,
            move |_| {
                if let Some(id) = handler.take() {
                    window.disconnect(id);
                }
            }
        ));
        let panel = GtkBox::builder()
            .orientation(Orientation::Vertical)
            .spacing(10)
            .border_width(18)
            .build();
        card.add(&panel);
        scroll.add(&card);
        body.pack_start(&scroll, true, true, 0);
        let css = gtk::CssProvider::new();
        let style = root.style_context();
        let dark = matches!(p.appearance, Appearance::Dark);
        let set_night = move |night: bool| {
            if night {
                style.add_class("night");
            } else {
                style.remove_class("night");
            }
        };
        let system_theme = matches!(p.appearance, Appearance::System);
        if system_theme {
            let settings = root.settings().ok_or(OpenError::Unavailable)?;
            set_night(settings.is_gtk_application_prefer_dark_theme());
            let changed = settings.connect_gtk_application_prefer_dark_theme_notify(move |s| {
                set_night(s.is_gtk_application_prefer_dark_theme());
            });
            let changed = RefCell::new(Some(changed));
            root.connect_destroy(move |_| {
                if let Some(id) = changed.take() {
                    settings.disconnect(id);
                }
            });
        } else {
            set_night(dark);
        }
        let desktop_controls = system_theme || p.high_contrast;
        css.load_from_data(br#"
            #ummka-password-page { background: #336f78 url('resource:///ummka/entry/aurora.svg') center / cover; }
            #ummka-password-page.night { background-image: url('resource:///ummka/entry/aurora-night.svg'); }
            .password-card { background-color: @theme_bg_color; color: @theme_fg_color; border-radius: 16px; }
            .password-detail, .password-error { color: @theme_fg_color; opacity: 1; }
            .password-error, .password-submit { font-weight: bold; }
            .password-card entry, .password-card button, .password-card check { border-color: mix(@theme_bg_color, @theme_fg_color, 0.65); }
            #ummka-password-page:not(.keyboard-navigation) :focus { box-shadow: none; outline-style: none; }
            #ummka-password-page.keyboard-navigation entry:focus, #ummka-password-page.keyboard-navigation button:focus { box-shadow: inset 0 0 0 2px @theme_fg_color; }
            #ummka-password-page.keyboard-navigation checkbutton:focus { outline: 2px solid @theme_fg_color; outline-offset: -2px; }
            .password-brand { background: url('resource:///ummka/entry/lockup-small.svg') center / contain no-repeat; }
            .password-back { color: white; transition: none; -gtk-icon-effect: none; }
            .password-back:hover, .password-back:active, #ummka-password-page.keyboard-navigation .password-back:focus {
                background: @theme_bg_color; color: @theme_fg_color;
            }
            .password-back:active { background-color: mix(@theme_bg_color, @theme_fg_color, 0.15); }
            .password-scroll { background: transparent; }
        "#).map_err(|_| OpenError::Unavailable)?;
        let viewport = scroll.child().ok_or(OpenError::Unavailable)?;
        for w in [
            root.upcast_ref::<gtk::Widget>(),
            card.upcast_ref(),
            back.upcast_ref(),
            mark.upcast_ref(),
            scroll.upcast_ref(),
            &viewport,
        ] {
            w.style_context()
                .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
        scroll.style_context().add_class("password-scroll");
        viewport.style_context().add_class("password-scroll");
        card.style_context().add_class("password-card");
        back.style_context().add_class("password-back");
        let site = p.site_name.trim();
        if !site.is_empty() {
            panel.add(&label(site));
        }
        let address = label(&p.server_url);
        address.set_direction(gtk::TextDirection::Ltr);
        address.style_context().add_class("password-detail");
        address
            .style_context()
            .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        panel.add(&address);
        let title = label("");
        title.set_margin_top(10);
        title.set_margin_bottom(4);
        panel.add(&title);
        let error = error_label();
        panel.add(&error);

        let password_fields = GtkBox::new(Orientation::Vertical, 10);
        let identifiers = &p.password_identifiers;
        let purpose = if identifiers.contains(&LoginIdentifier::Email)
            && !identifiers.contains(&LoginIdentifier::Ldap)
        {
            gtk::InputPurpose::Email
        } else {
            gtk::InputPurpose::FreeForm
        };
        let (login, login_error) = field(&password_fields, &p.login_label, purpose);
        if let Some(initial) = &p.initial_login {
            login.set_text(initial);
        }
        login.set_input_hints(gtk::InputHints::NO_SPELLCHECK);
        let (password, password_error) = field(
            &password_fields,
            lang.text("Password", "Пароль"),
            gtk::InputPurpose::Password,
        );
        password.set_visibility(false);
        password.set_input_hints(gtk::InputHints::NO_SPELLCHECK);
        let reveal = gtk::CheckButton::with_label(lang.text("Show password", "Показать пароль"));
        password_fields.add(&reveal);
        panel.add(&password_fields);
        let second_fields = GtkBox::new(Orientation::Vertical, 10);
        let who = label("");
        second_fields.add(&who);
        let (code, code_error) = field(
            &second_fields,
            lang.text("Authenticator code", "Код из приложения"),
            gtk::InputPurpose::Digits,
        );
        let hint = label(lang.text(
            "You can paste a code with spaces or hyphens.",
            "Можно вставить код с пробелами и дефисами.",
        ));
        hint.style_context().add_class("password-detail");
        for description in [&who, &hint] {
            if let (Some(node), Some(other)) = (code.accessible(), description.accessible()) {
                node.add_relationship(atk::RelationType::DescribedBy, &other);
            }
        }
        for label in [&hint, &error, &login_error, &password_error, &code_error] {
            label
                .style_context()
                .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
        second_fields.add(&hint);
        panel.add(&second_fields);
        let row = GtkBox::builder()
            .halign(Align::End)
            .spacing(8)
            .margin_top(8)
            .build();
        let cancel = Button::with_label(lang.text("Cancel", "Отмена"));
        let submit = Button::new();
        submit.style_context().add_class("password-submit");
        for widget in [
            login.upcast_ref::<gtk::Widget>(),
            password.upcast_ref(),
            code.upcast_ref(),
            reveal.upcast_ref(),
            cancel.upcast_ref(),
            submit.upcast_ref(),
        ] {
            widget
                .style_context()
                .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
        let action = gtk::Stack::new();
        let idle = Label::new(None);
        let progress = Label::new(None);
        let waiting = GtkBox::new(Orientation::Horizontal, 6);
        waiting.set_halign(Align::Center);
        let spinner = gtk::Spinner::new();
        waiting.add(&spinner);
        waiting.add(&progress);
        action.add_named(&idle, "idle");
        action.add_named(&waiting, "waiting");
        submit.add(&action);
        row.add(&cancel);
        row.add(&submit);
        panel.add(&row);
        if !desktop_controls {
            // GTK ships both Adwaita variants. Desktop themes may ship just one.
            let variant = dark.then_some("dark");
            let theme =
                gtk::CssProvider::named("Adwaita", variant).ok_or(OpenError::Unavailable)?;
            apply_widget_theme(root.upcast_ref(), &theme);
        }
        Ok(Rc::new(Self {
            root,
            language: lang,
            initial_message: p.initial_message,
            form,
            ldap_only: matches!(identifiers.as_slice(), [LoginIdentifier::Ldap]),
            back,
            _focus_input: (keys, press),
            title,
            password_fields,
            login,
            password,
            reveal,
            second_fields,
            who,
            code,
            error,
            login_error,
            password_error,
            code_error,
            described: RefCell::default(),
            busy: Cell::default(),
            cancel,
            submit,
            action,
            idle,
            progress,
            spinner,
            done: RefCell::default(),
        }))
    }

    pub(super) async fn present(self: &Rc<Self>) -> Result<Outcome, OpenError> {
        let (send, recv) = oneshot::channel();
        self.done.replace(Some(send));
        self.reveal.connect_toggled(glib::clone!(
            #[weak(rename_to = this)]
            self,
            move |button| this.password.set_visibility(button.is_active())
        ));
        for entry in [&self.login, &self.password, &self.code] {
            entry.connect_changed(glib::clone!(
                #[weak(rename_to = this)]
                self,
                move |_| this.clear_error()
            ));
        }
        self.login.connect_activate(glib::clone!(
            #[weak(rename_to = this)]
            self,
            move |_| {
                if !this.busy.get()
                    && !this.login.text().trim().is_empty()
                    && this.password.text().is_empty()
                {
                    this.password.grab_focus();
                } else {
                    this.send();
                }
            }
        ));
        for entry in [&self.code, &self.password] {
            entry.connect_activate(glib::clone!(
                #[weak(rename_to = this)]
                self,
                move |_| this.send()
            ));
        }
        self.submit.connect_clicked(glib::clone!(
            #[weak(rename_to = this)]
            self,
            move |_| this.send()
        ));
        self.back.connect_clicked(glib::clone!(
            #[weak(rename_to = this)]
            self,
            move |_| this.back()
        ));
        self.cancel.connect_clicked(glib::clone!(
            #[weak(rename_to = this)]
            self,
            move |_| {
                if this.form.cancel() {
                    this.finish(Outcome::Cancelled);
                }
            }
        ));
        self.root.connect_key_press_event(glib::clone!(
            #[weak(rename_to = this)]
            self,
            #[upgrade_or]
            glib::Propagation::Proceed,
            move |_, event| {
                if event.keyval() == gdk::keys::constants::Escape {
                    this.back();
                    glib::Propagation::Stop
                } else {
                    glib::Propagation::Proceed
                }
            }
        ));
        self.root.connect_destroy(glib::clone!(
            #[weak(rename_to = this)]
            self,
            move |_| {
                this.form.cancel();
                this.done.take();
            }
        ));
        self.root.show_all();
        self.stage(false);
        if let Some(message) = &self.initial_message {
            self.show_error(&self.password, &self.error, message);
        }
        recv.await.map_err(|_| OpenError::Unavailable)
    }

    fn finish(&self, outcome: Outcome) {
        self.code.set_text("");
        self.password.set_text("");
        self.login.set_text("");
        if let Some(send) = self.done.take() {
            let _ = send.send(outcome);
        }
    }

    fn back(&self) {
        if self.busy.get() {
            return;
        }
        if self.form.back() {
            self.stage(false);
        } else if self.form.cancel() {
            self.finish(Outcome::Back);
        }
    }

    fn stage(&self, second: bool) {
        let lang = self.language;
        self.clear_error();
        self.password.set_text("");
        self.code.set_text("");
        self.reveal.set_active(false);
        self.password_fields.set_visible(!second);
        self.second_fields.set_visible(second);
        let title = if second {
            lang.text("Verification code", "Код подтверждения")
        } else {
            lang.text("Sign in with a password", "Вход по паролю")
        };
        self.title.set_markup(&format!(
            "<span size='x-large' weight='bold'>{title}</span>"
        ));
        self.idle.set_text(if second {
            lang.text("Verify", "Подтвердить")
        } else {
            lang.text("Sign in", "Войти")
        });
        self.progress.set_text(if second {
            lang.text("Verifying…", "Проверяем…")
        } else {
            lang.text("Signing in…", "Входим…")
        });
        self.set_busy(false);
        if second {
            let login = self.login.text();
            self.who.set_text(&match lang {
                Language::En => format!("Enter the six-digit authenticator code for {login}."),
                Language::Ru => format!("Введите шесть цифр из приложения для {login}."),
            });
            self.code.grab_focus();
        } else if self.login.text().is_empty() {
            self.login.grab_focus();
        } else {
            self.password.grab_focus();
        }
    }

    fn set_busy(&self, busy: bool) {
        self.busy.set(busy);
        self.spinner.set_active(busy);
        self.action
            .set_visible_child_name(if busy { "waiting" } else { "idle" });
        if let Some(node) = self.submit.accessible() {
            node.set_name(&if busy {
                self.progress.text()
            } else {
                self.idle.text()
            });
            node.notify_state_change(
                glib::translate::IntoGlib::into_glib(atk::StateType::Busy) as atk::State,
                busy,
            );
        }
        for field in [&self.login, &self.password, &self.code] {
            field.set_editable(!busy);
        }
        for button in [&self.back, &self.cancel, self.reveal.upcast_ref()] {
            button.set_sensitive(!busy);
        }
    }

    fn clear_error(&self) {
        if let Some((entry, label)) = self.described.take() {
            if let (Some(node), Some(message)) = (entry.accessible(), label.accessible()) {
                node.remove_relationship(atk::RelationType::DescribedBy, &message);
            }
            label.hide();
        }
    }

    fn show_error(&self, field: &Entry, label: &Label, message: &str) {
        self.clear_error();
        label.set_text(message);
        label.show();
        if let (Some(node), Some(description)) = (field.accessible(), label.accessible()) {
            node.add_relationship(atk::RelationType::DescribedBy, &description);
        }
        self.described.replace(Some((field.clone(), label.clone())));
        field.grab_focus();
    }

    fn send(self: &Rc<Self>) {
        if self.busy.replace(true) {
            return;
        }
        let second = self.form.stage() == PasswordStage::SecondFactor;
        self.clear_error();
        self.reveal.set_active(false);
        self.set_busy(true);
        let form = self.form.clone();
        let login = self.login.text();
        let secret = if second {
            self.code.text()
        } else {
            self.password.text()
        }
        .to_string();
        let ldap_only = self.ldap_only;
        let task = tauri::async_runtime::spawn(async move {
            if second {
                form.submit_code(&secret).await
            } else {
                form.submit_password(&login, secret, ldap_only).await
            }
        });
        let page = Rc::downgrade(self);
        glib::MainContext::default().spawn_local(async move {
            let result = task.await;
            let Some(page) = page.upgrade() else { return };
            if page.done.borrow().is_none() {
                return;
            }
            page.set_busy(false);
            match result {
                Ok(Ok(PasswordResult::SignedIn(account))) => page.finish(Outcome::SignedIn {
                    user_id: account.user_id().to_owned(),
                }),
                Ok(Ok(PasswordResult::SecondFactorRequired)) => page.stage(true),
                Ok(Err(err)) => page.failed(err, second),
                Err(_) => {
                    page.done.take();
                }
            }
        });
    }

    fn failed(&self, err: PasswordFormError, was_second: bool) {
        use PasswordFormError::*;
        let second = self.form.stage() == PasswordStage::SecondFactor;
        if was_second && !second {
            self.stage(false);
        }
        let field = if second { &self.code } else { &self.password };
        let lang = self.language;
        let message = match err {
            SignIn(SignInError::ResetRequired(prompt)) => return self.finish(Outcome::ResetRequired { prompt, login: self.login.text().to_string() }),
            MissingLogin => return self.show_error(
                &self.login, &self.login_error, lang.text("Enter your login.", "Введите логин."),
            ),
            MissingPassword => return self.show_error(
                field, &self.password_error, lang.text("Enter your password.", "Введите пароль."),
            ),
            InvalidCode => return self.show_error(
                field, &self.code_error, lang.text("Enter six digits.", "Введите шесть цифр."),
            ),
            RejectedCode => {
                self.code.set_text("");
                return self.show_error(field, &self.code_error, lang.text(
                    "Invalid code. Enter a new code from your authenticator.",
                    "Неверный код. Введите новый из приложения.",
                ));
            }
            SignIn(SignInError::Authentication(AuthError::Server(error))) => {
                match (error.status_code, error.id.as_deref()) {
                    (401, Some("api.user.login.invalid_credentials_email_username"
                        | "api.user.login.invalid_credentials_username"
                        | "api.user.login.invalid_credentials_email"
                        | "api.user.login.invalid_credentials_sso")) => {
                        self.show_error(field, &self.error, lang.text(
                            "Incorrect login or password.", "Неверный логин или пароль.",
                        ));
                        field.select_region(0, -1);
                        return;
                    }
                    (401, Some("api.user.login.not_verified.app_error")) => {
                        self.show_error(&self.login, &self.error, lang.text(
                            "Verify your email address using the link in your email, then sign in again.",
                            "Подтвердите адрес почты по ссылке из письма, затем войдите снова.",
                        ));
                        self.login.set_position(-1);
                        return;
                    }
                    _ => {
                        if let Some(message) = error.message.filter(|s| !s.trim().is_empty()) {
                            return self.show_error(field, &self.error, &message);
                        }
                        lang.text("The server declined sign-in. Try again.", "Сервер отклонил вход. Попробуйте ещё раз.")
                    }
                }
            }
            SignIn(SignInError::NotSaved { revocation: Revocation::Confirmed, .. }) => lang.text(
                "Couldn’t save your sign-in on this device. The new server session was closed.",
                "Не удалось сохранить вход на устройстве. Новая сессия на сервере завершена.",
            ),
            SignIn(SignInError::NotSaved { .. }) => lang.text(
                "Couldn’t save your sign-in. The server hasn’t confirmed that the session was closed.",
                "Не удалось сохранить вход. Сервер не подтвердил завершение новой сессии.",
            ),
            SignIn(SignInError::Authentication(AuthError::Transport(_))) => lang.text(
                "Couldn’t connect to the server. Try again.", "Не удалось подключиться к серверу. Попробуйте ещё раз.",
            ),
            Unavailable | SignIn(SignInError::Interrupted) if self.form.stage() == PasswordStage::Submitting => {
                self.done.take();
                return;
            }
            _ => lang.text("Couldn’t verify sign-in. Try again.", "Не удалось подтвердить вход. Попробуйте ещё раз."),
        };
        self.show_error(field, &self.error, message);
    }
}

#[cfg(test)]
mod tests;
