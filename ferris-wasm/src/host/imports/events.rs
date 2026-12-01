//! `events` import bridge: pubsub publishing and host-delivered notifications.

use crate::ferris::framework::types as wit_types;
use crate::host::{Capability, HostState};

use super::classify;

impl crate::ferris::framework::events::Host for HostState {
    async fn publish(
        &mut self,
        channel: String,
        event_type: String,
        payload: String,
    ) -> Result<(), wit_types::Error> {
        self.require(Capability::Pubsub)?;
        // The declaration is enforcement, not documentation: once the app has
        // described itself, publishing to a channel it did not declare is
        // refused before the broadcaster sees it.
        if !self.may_publish(&channel) {
            return Err(wit_types::Error::PermissionDenied(format!(
                "channel `{channel}` is not declared as a subscription"
            )));
        }
        classify(
            self.api()
                .pubsub_publish(&channel, &event_type, &payload)
                .await,
        )
    }

    async fn notify(
        &mut self,
        to: String,
        channel: String,
        title: String,
        message: String,
    ) -> Result<(), wit_types::Error> {
        self.require(Capability::Notifications)?;
        classify(
            self.api()
                .notification_send(&to, &channel, &title, &message)
                .await,
        )
    }
}
