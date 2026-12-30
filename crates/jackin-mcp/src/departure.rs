//! Un agent arrêté brutalement ne prévient pas : seule sa connexion fermée le dit.

use std::{
    pin::Pin,
    task::{Context, Poll},
};

use axum::{
    body::{Body, Bytes, HttpBody},
    extract::Request,
    middleware::Next,
    response::Response,
};
use http_body::{Frame, SizeHint};
use tokio_util::sync::{CancellationToken, DropGuard};

/// Joint à la requête : annulé dès que plus personne ne lit sa réponse.
#[derive(Clone)]
pub struct Departure(pub CancellationToken);

pub async fn watch(mut request: Request, next: Next) -> Response {
    let gone = CancellationToken::new();
    request.extensions_mut().insert(Departure(gone.clone()));
    // Avant l'appel : l'agent peut aussi partir pendant que la réponse se prépare.
    let guard = gone.drop_guard();
    next.run(request).await.map(|body| {
        Body::new(Watched {
            body,
            _guard: guard,
        })
    })
}

struct Watched {
    body: Body,
    _guard: DropGuard,
}

impl HttpBody for Watched {
    type Data = Bytes;
    type Error = axum::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, axum::Error>>> {
        Pin::new(&mut self.body).poll_frame(context)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}
