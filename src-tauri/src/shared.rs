//! Mémoire partagée avec la page : WebView2 lit l'image là où Rust l'a écrite, sans la transporter.

use std::{
    cell::RefCell,
    sync::{Arc, Mutex},
};

use jackin_rdp::Tile;
use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, ICoreWebView2_17, ICoreWebView2Environment12,
    ICoreWebView2SharedBuffer,
};
use windows::core::{HSTRING, Interface};

use crate::sessions::lock;

/// Autant que d'images envoyées sans réponse : la page a fini de lire une place quand elle resert.
const SLOTS: usize = 2;

thread_local! {
    /// WebView2 ne se manipule que sur le fil principal : ses tampons y restent.
    static BUFFERS: RefCell<Vec<(String, u32, ICoreWebView2SharedBuffer)>> = const { RefCell::new(Vec::new()) };
}

#[derive(Clone, Copy)]
struct Memory {
    address: usize,
    slot: usize,
    generation: u32,
}

pub struct Shared {
    app: AppHandle,
    id: String,
    ready: Arc<Mutex<Option<Memory>>>,
    asked: usize,
    generation: u32,
    next: usize,
}

impl Shared {
    pub fn new(app: AppHandle, id: String) -> Self {
        Self {
            app,
            id,
            ready: Arc::default(),
            asked: 0,
            generation: 0,
            next: 0,
        }
    }

    /// Range l'image et rend le message qui la désigne : son en-tête, sa place, son tampon, puis deux
    /// octets vides, qui le distinguent d'une image entière.
    /// `None` tant que la mémoire n'est pas prête : l'image part alors par le canal.
    pub fn place(&mut self, tile: &Tile<'_>) -> Option<Vec<u8>> {
        let whole = tile.whole();
        if whole > self.asked {
            self.asked = whole;
            self.generation += 1;
            self.create(whole, self.generation);
        }
        let memory = (*lock(&self.ready)).filter(|m| whole <= m.slot)?;
        let place = self.next % SLOTS;
        self.next += 1;
        // SAFETY: le tampon vit jusqu'à la fin de la session, chaque place fait `slot` octets, et le
        // contrôle de flux garantit que la page a fini de lire celle-ci.
        let target = unsafe {
            std::slice::from_raw_parts_mut(
                (memory.address as *mut u8).add(place * memory.slot),
                tile.size(),
            )
        };
        tile.write(target);
        let mut message = tile.header().to_vec();
        message.extend((place as u16).to_le_bytes());
        message.extend((memory.generation as u16).to_le_bytes());
        message.extend([0; 2]);
        Some(message)
    }

    fn create(&self, slot: usize, generation: u32) {
        let (ready, id) = (self.ready.clone(), self.id.clone());
        let Some(window) = self.app.get_webview_window("main") else {
            return;
        };
        let _ = window.with_webview(move |webview| {
            let create = || -> windows::core::Result<Memory> {
                // SAFETY: appels COM sur le fil principal, celui de WebView2.
                unsafe {
                    let buffer = webview
                        .environment()
                        .cast::<ICoreWebView2Environment12>()?
                        .CreateSharedBuffer((slot * SLOTS) as u64)?;
                    let mut address = std::ptr::null_mut();
                    buffer.Buffer(&mut address)?;
                    let about =
                        format!(r#"{{"id":"{id}","generation":{generation},"slot":{slot}}}"#);
                    webview
                        .controller()
                        .CoreWebView2()?
                        .cast::<ICoreWebView2_17>()?
                        .PostSharedBufferToScript(
                            &buffer,
                            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                            &HSTRING::from(about),
                        )?;
                    BUFFERS.with_borrow_mut(|all| all.push((id.clone(), generation, buffer)));
                    Ok(Memory {
                        address: address as usize,
                        slot,
                        generation,
                    })
                }
            };
            match create() {
                Ok(memory) => *lock(&ready) = Some(memory),
                Err(error) => tracing::warn!(%error, "pas de mémoire partagée"),
            }
        });
    }
}

impl Drop for Shared {
    fn drop(&mut self) {
        *lock(&self.ready) = None;
        let id = std::mem::take(&mut self.id);
        if let Some(window) = self.app.get_webview_window("main") {
            let _ = window.with_webview(move |_| {
                BUFFERS.with_borrow_mut(|all| {
                    all.retain(|(owner, _, buffer)| {
                        if *owner != id {
                            return true;
                        }
                        // SAFETY: fil principal, et plus personne n'écrit dans ce tampon.
                        let _ = unsafe { buffer.Close() };
                        false
                    });
                });
            });
        }
    }
}
