//! Boutons de la barre de titre. L'interface les dessine ; ici, une fenêtre transparente posée
//! dessus reçoit la souris et les annonce à Windows comme les siens. C'est ce qui garde les
//! dispositions de Windows 11 au survol d'« Agrandir », et des boutons utilisables même quand un
//! dialogue bloque l'interface.

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Button {
    Minimize,
    Maximize,
    Close,
}

/// Aussi appelée par la page, pour les lecteurs d'écran.
#[tauri::command]
pub fn press_window_button(window: WebviewWindow, button: Button) -> tauri::Result<()> {
    match button {
        Button::Minimize => window.minimize(),
        Button::Maximize if window.is_maximized()? => window.unmaximize(),
        Button::Maximize => window.maximize(),
        Button::Close => window.close(),
    }
}

/// Taille des trois boutons, en pixels de l'écran. Ils occupent le coin en haut à droite.
#[tauri::command]
pub fn place_window_buttons(window: WebviewWindow, width: i32, height: i32) {
    #[cfg(windows)]
    if let Err(error) = native::place(&window, width, height) {
        tracing::warn!(%error, "boutons de la fenêtre laissés à la page");
    }
    #[cfg(not(windows))]
    let _ = (window, width, height);
}

/// Tout s'y passe sur le fil principal, celui de la fenêtre.
#[cfg(windows)]
mod native {
    use std::cell::{Cell, OnceCell};

    use tauri::{Emitter, WebviewWindow, WindowEvent};
    use windows::{
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
            System::LibraryLoader::GetModuleHandleW,
            UI::{
                Input::KeyboardAndMouse::{
                    TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent,
                },
                WindowsAndMessaging::{
                    CreateWindowExW, DefWindowProcW, GetClientRect, GetWindowRect, HTCLOSE,
                    HTMAXBUTTON, HTMINBUTTON, HWND_TOP, IDC_ARROW, LoadCursorW, RegisterClassW,
                    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetWindowPos,
                    WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
                    WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS,
                    WS_VISIBLE,
                },
            },
        },
        core::w,
    };

    use super::{Button, press_window_button};

    struct Buttons {
        window: WebviewWindow,
        handle: HWND,
        size: Cell<(i32, i32)>,
        hovered: Cell<Option<Button>>,
        pressed: Cell<Option<Button>>,
    }

    thread_local! {
        static BUTTONS: OnceCell<Buttons> = const { OnceCell::new() };
    }

    fn with_buttons(action: impl FnOnce(&Buttons)) {
        BUTTONS.with(|buttons| buttons.get().map(action));
    }

    pub fn place(window: &WebviewWindow, width: i32, height: i32) -> tauri::Result<()> {
        if BUTTONS.with(|buttons| buttons.get().is_none()) {
            let handle = create(window.hwnd()?).map_err(std::io::Error::from)?;
            BUTTONS.with(|buttons| {
                buttons.get_or_init(|| Buttons {
                    window: window.clone(),
                    handle,
                    size: Cell::default(),
                    hovered: Cell::default(),
                    pressed: Cell::default(),
                });
            });
            window.on_window_event(|event| {
                if let WindowEvent::Resized(_) = event {
                    with_buttons(Buttons::align);
                }
            });
        }
        with_buttons(|buttons| {
            buttons.size.set((width, height));
            buttons.align();
        });
        Ok(())
    }

    fn create(parent: HWND) -> windows::core::Result<HWND> {
        let class = w!("JACKIN_WINDOW_BUTTONS");
        // SAFETY: classe et fenêtre sont créées sur le fil de `parent`, qui détruira la fenêtre.
        unsafe {
            let instance = GetModuleHandleW(None)?.into();
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(on_message),
                hInstance: instance,
                hCursor: LoadCursorW(None, IDC_ARROW)?,
                lpszClassName: class,
                // Sans pinceau, rien n'est peint : les boutons de la page restent visibles.
                ..Default::default()
            });
            let handle = CreateWindowExW(
                Default::default(),
                class,
                None,
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(instance),
                None,
            )?;
            // Windows l'a rangée sous les autres, donc sous la page.
            let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE;
            SetWindowPos(handle, Some(HWND_TOP), 0, 0, 0, 0, flags)?;
            Ok(handle)
        }
    }

    impl Buttons {
        fn align(&self) {
            let (width, height) = self.size.get();
            let mut area = RECT::default();
            let Ok(parent) = self.window.hwnd() else {
                return;
            };
            // SAFETY: les deux fenêtres existent tant que l'application tourne.
            unsafe {
                if GetClientRect(parent, &mut area).is_ok() {
                    let left = area.right - width;
                    let flags = SWP_NOACTIVATE | SWP_NOZORDER;
                    let _ = SetWindowPos(self.handle, None, left, 0, width, height, flags);
                }
            }
        }

        fn hover(&self, button: Option<Button>) {
            if self.hovered.replace(button) != button {
                let _ = self.window.emit("window-button-hover", button);
            }
        }

        fn release(&self, button: Option<Button>) {
            if self.pressed.take() == button
                && let Some(button) = button
            {
                // La fenêtre va bouger ou disparaître sous la souris.
                self.hover(None);
                if let Err(error) = press_window_button(self.window.clone(), button) {
                    tracing::warn!(%error, "bouton de la fenêtre sans effet");
                }
            }
        }
    }

    /// Le bouton désigné par Windows, tel que l'a annoncé `zone`.
    fn button(zone: WPARAM) -> Option<Button> {
        match zone.0 as u32 {
            HTMINBUTTON => Some(Button::Minimize),
            HTMAXBUTTON => Some(Button::Maximize),
            HTCLOSE => Some(Button::Close),
            _ => None,
        }
    }

    /// Trois boutons de même largeur.
    fn zone(handle: HWND, position: LPARAM) -> u32 {
        let mut area = RECT::default();
        // SAFETY: `area` vit le temps de l'appel ; en cas d'échec, elle reste vide.
        let _ = unsafe { GetWindowRect(handle, &mut area) };
        // La position peut être négative, sur un écran à gauche du principal.
        let x = i32::from(position.0 as i16) - area.left;
        let width = area.right - area.left;
        match x * 3 {
            x if x < width => HTMINBUTTON,
            x if x < width * 2 => HTMAXBUTTON,
            _ => HTCLOSE,
        }
    }

    unsafe extern "system" fn on_message(
        handle: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match message {
            WM_NCHITTEST => return LRESULT(zone(handle, lparam) as isize),
            WM_NCMOUSEMOVE => {
                let mut tracking = TRACKMOUSEEVENT {
                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: handle,
                    dwHoverTime: 0,
                };
                // SAFETY: `tracking` vit le temps de l'appel.
                let _ = unsafe { TrackMouseEvent(&mut tracking) };
                with_buttons(|buttons| buttons.hover(button(wparam)));
            }
            WM_NCMOUSELEAVE => with_buttons(|buttons| {
                buttons.hover(None);
                buttons.pressed.set(None);
            }),
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                with_buttons(|buttons| buttons.pressed.set(button(wparam)));
                return LRESULT(0);
            }
            WM_NCLBUTTONUP => {
                with_buttons(|buttons| buttons.release(button(wparam)));
                return LRESULT(0);
            }
            _ => {}
        }
        // SAFETY: message transmis tel que Windows l'a envoyé.
        unsafe { DefWindowProcW(handle, message, wparam, lparam) }
    }
}
