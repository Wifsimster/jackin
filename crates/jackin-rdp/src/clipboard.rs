//! Presse-papiers partagé avec le bureau distant : du texte seulement.
//!
//! IronRDP sait brancher celui de Windows, mais il faudrait à chaque session une fenêtre et sa boucle
//! de messages, et le serveur verrait passer tout ce qui se copie sur ce PC. Ici, il ne connaît que
//! le texte proposé par `Remote::offer`.

use std::sync::{Arc, Mutex};

use ironrdp_cliprdr::{
    backend::{ClipboardMessage, CliprdrBackend, CliprdrBackendFactory},
    pdu::{
        ClipboardFormat, ClipboardFormatId, ClipboardGeneralCapabilityFlags, FileContentsRequest,
        FileContentsResponse, FormatDataRequest, FormatDataResponse, LockDataId,
    },
};
use tokio::sync::mpsc::UnboundedSender;

use crate::lock;

const TEXT: ClipboardFormatId = ClipboardFormatId::CF_UNICODETEXT;

#[derive(Default)]
struct State {
    /// Dernier texte commun aux deux côtés, d'où qu'il vienne.
    text: Option<String>,
    /// Le serveur accepte les annonces.
    ready: bool,
    /// Le serveur sait que `text` est à sa disposition.
    announced: bool,
}

type Send = dyn Fn(ClipboardMessage) + std::marker::Send + Sync;

#[derive(Clone)]
pub(crate) struct Clipboard {
    state: Arc<Mutex<State>>,
    send: Arc<Send>,
    copied: UnboundedSender<String>,
}

impl std::fmt::Debug for Clipboard {
    // Jamais le texte : il peut finir dans le journal.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Clipboard")
    }
}

impl Clipboard {
    /// `send` écrit au serveur, `copied` reçoit chaque texte copié là-bas.
    pub fn new(
        send: impl Fn(ClipboardMessage) + std::marker::Send + Sync + 'static,
        copied: UnboundedSender<String>,
    ) -> Self {
        Self {
            state: Arc::default(),
            send: Arc::new(send),
            copied,
        }
    }

    /// Propose ce texte au serveur, qui le demandera pour le coller.
    pub fn offer(&self, text: String) {
        let mut state = lock(&self.state);
        // Le proposer encore effacerait ce qui vient d'être copié là-bas, une image par exemple.
        if state.text.as_ref() == Some(&text) {
            return;
        }
        state.text = Some(text);
        state.announced = false;
        if state.ready {
            self.announce(&mut state);
        }
    }

    fn announce(&self, state: &mut State) {
        state.announced = state.text.is_some();
        let formats = state.text.iter().map(|_| ClipboardFormat::new(TEXT));
        (self.send)(ClipboardMessage::SendInitiateCopy(formats.collect()));
    }
}

impl CliprdrBackendFactory for Clipboard {
    fn build_cliprdr_backend(&self) -> Box<dyn CliprdrBackend> {
        lock(&self.state).ready = false;
        Box::new(self.clone())
    }
}

ironrdp_core::impl_as_any!(Clipboard);

impl CliprdrBackend for Clipboard {
    // Sert aux fichiers, que JackIn ne transfère pas.
    fn temporary_directory(&self) -> &str {
        ""
    }

    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        ClipboardGeneralCapabilityFlags::empty()
    }

    fn on_request_format_list(&mut self) {
        self.announce(&mut lock(&self.state));
    }

    fn on_ready(&mut self) {
        let mut state = lock(&self.state);
        state.ready = true;
        // Proposé pendant que le serveur se préparait.
        if state.text.is_some() && !state.announced {
            self.announce(&mut state);
        }
    }

    fn on_format_list_response(&mut self, ok: bool) {
        if !ok {
            tracing::warn!("le serveur a refusé le presse-papiers");
            // Le prochain passage sur l'écran le proposera de nouveau.
            lock(&self.state).text = None;
        }
    }

    fn on_process_negotiated_capabilities(&mut self, _: ClipboardGeneralCapabilityFlags) {}

    fn on_remote_copy(&mut self, formats: &[ClipboardFormat]) {
        if formats.iter().any(|format| format.id() == TEXT) {
            (self.send)(ClipboardMessage::SendInitiatePaste(TEXT));
        }
    }

    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        let response = match &lock(&self.state).text {
            Some(text) if request.format == TEXT => FormatDataResponse::new_unicode_string(text),
            _ => FormatDataResponse::new_error(),
        };
        (self.send)(ClipboardMessage::SendFormatData(response));
    }

    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        if response.is_error() {
            return;
        }
        match response.to_unicode_string() {
            Ok(text) if !text.is_empty() => {
                lock(&self.state).text = Some(text.clone());
                let _ = self.copied.send(text);
            }
            Ok(_) => {}
            Err(error) => tracing::warn!("texte copié illisible : {error}"),
        }
    }

    // Aucun fichier n'est jamais proposé ni demandé.
    fn on_file_contents_request(&mut self, _: FileContentsRequest) {}
    fn on_file_contents_response(&mut self, _: FileContentsResponse<'_>) {}
    fn on_lock(&mut self, _: LockDataId) {}
    fn on_unlock(&mut self, _: LockDataId) {}
}

#[cfg(test)]
mod tests {
    use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

    use super::*;

    fn clipboard() -> (
        Clipboard,
        UnboundedReceiver<ClipboardMessage>,
        UnboundedReceiver<String>,
    ) {
        let (send, sent) = unbounded_channel();
        let (copy, copied) = unbounded_channel();
        let clipboard = Clipboard::new(move |message| send.send(message).unwrap(), copy);
        (clipboard, sent, copied)
    }

    /// Nombre de formats annoncés, ou `None` si rien n'est parti.
    fn announced(sent: &mut UnboundedReceiver<ClipboardMessage>) -> Option<usize> {
        match sent.try_recv() {
            Ok(ClipboardMessage::SendInitiateCopy(formats)) => Some(formats.len()),
            Ok(other) => panic!("{other:?}"),
            Err(_) => None,
        }
    }

    fn pasted(
        clipboard: &mut Clipboard,
        sent: &mut UnboundedReceiver<ClipboardMessage>,
        format: ClipboardFormatId,
    ) -> Option<String> {
        clipboard.on_format_data_request(FormatDataRequest { format });
        let Ok(ClipboardMessage::SendFormatData(response)) = sent.try_recv() else {
            panic!("pas de réponse");
        };
        (!response.is_error()).then(|| response.to_unicode_string().unwrap())
    }

    #[test]
    fn a_text_offered_too_early_waits_for_the_server() {
        let (mut clipboard, mut sent, _copied) = clipboard();
        clipboard.on_request_format_list();
        assert_eq!(announced(&mut sent), Some(0));
        assert_eq!(pasted(&mut clipboard, &mut sent, TEXT), None);

        clipboard.offer("é€\r\n".into());
        assert_eq!(announced(&mut sent), None);
        clipboard.on_ready();
        assert_eq!(announced(&mut sent), Some(1));
        assert_eq!(
            pasted(&mut clipboard, &mut sent, TEXT).as_deref(),
            Some("é€\r\n")
        );
        assert_eq!(
            pasted(&mut clipboard, &mut sent, ClipboardFormatId::CF_DIB),
            None
        );
    }

    #[test]
    fn a_text_copied_there_is_not_offered_back() {
        let (mut clipboard, mut sent, mut copied) = clipboard();
        clipboard.on_ready();
        // Une image : rien à en faire ici.
        clipboard.on_remote_copy(&[ClipboardFormat::new(ClipboardFormatId::CF_DIB)]);
        assert!(sent.try_recv().is_err());

        clipboard.on_remote_copy(&[ClipboardFormat::new(TEXT)]);
        assert!(matches!(
            sent.try_recv(),
            Ok(ClipboardMessage::SendInitiatePaste(TEXT))
        ));
        clipboard.on_format_data_response(FormatDataResponse::new_unicode_string("là-bas"));
        assert_eq!(copied.try_recv().as_deref(), Ok("là-bas"));

        clipboard.offer("là-bas".into());
        assert_eq!(announced(&mut sent), None);
        clipboard.offer("ici".into());
        assert_eq!(announced(&mut sent), Some(1));
    }

    #[test]
    fn a_refused_text_is_offered_again() {
        let (mut clipboard, mut sent, _copied) = clipboard();
        clipboard.on_ready();
        clipboard.offer("ici".into());
        assert_eq!(announced(&mut sent), Some(1));
        clipboard.on_format_list_response(false);
        clipboard.offer("ici".into());
        assert_eq!(announced(&mut sent), Some(1));
        assert_eq!(format!("{clipboard:?}"), "Clipboard");
    }
}
