//! `email.send`: the same composed-message path as `POST /api/email/send`,
//! reaching the transport the composition root installed.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler};
use ferris_core::{Result, Value};

use super::{EMAIL_SEND_METHOD, current_user, from_params, invalid};

struct EmailSendMethod {
    api: ApiState,
    limiter: Arc<ferris_email::http::EmailRateLimiter>,
}

#[async_trait]
impl MethodHandler for EmailSendMethod {
    async fn call(&self, params: Value) -> Result<Value> {
        let request: ferris_email::http::SendRequest = from_params(&params, EMAIL_SEND_METHOD)?;
        let user = current_user(EMAIL_SEND_METHOD)?;
        ferris_email::http::reference_guard(
            &self.api.pool,
            &user,
            request.reference_doctype.as_deref(),
            request.reference_name.as_deref(),
        )
        .await?;
        let Some(transport) = ferris_email::http::installed() else {
            return Err(invalid(
                "email transport is not running in this process (start the worker role)",
            ));
        };
        ferris_email::http::enqueue_send(transport.as_ref(), &self.limiter, &user, request)
            .await
            .map_err(ferris_email::http::SendRefusal::into_core)
    }
}

pub(super) fn handler(api: &ApiState) -> Arc<dyn MethodHandler> {
    Arc::new(EmailSendMethod {
        api: api.clone(),
        limiter: Arc::new(ferris_email::http::EmailRateLimiter::new()),
    })
}
