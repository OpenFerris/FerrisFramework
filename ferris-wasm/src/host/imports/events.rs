//! `events` import bridge: pubsub publishing and host-delivered notifications.

use crate::ferris::framework::types as wit_types;
use crate::host::{Capability, HostState};

use super::{classify, with_state};

impl crate::ferris::framework::events::Host for HostState {}

impl<T> crate::ferris::framework::events::HostWithStore<T>
    for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn publish(
        accessor: &wasmtime::component::Accessor<T, Self>,
        channel: String,
        event_type: String,
        payload: String,
    ) -> Result<(), wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Pubsub)?;
            // The declaration is enforcement, not documentation: once the app has
            // described itself, publishing to a channel it did not declare is
            // refused before the broadcaster sees it.
            if !state.may_publish(&channel) {
                return Err(wit_types::Error::PermissionDenied(format!(
                    "channel `{channel}` is not declared as a subscription"
                )));
            }
            Ok(state.call())
        })?;
        classify(
            call.api()
                .pubsub_publish(&channel, &event_type, &payload)
                .await,
        )
    }

    async fn notify(
        accessor: &wasmtime::component::Accessor<T, Self>,
        to: String,
        channel: String,
        title: String,
        message: String,
    ) -> Result<(), wit_types::Error> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Notifications)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .notification_send(&to, &channel, &title, &message)
                .await,
        )
    }
}
