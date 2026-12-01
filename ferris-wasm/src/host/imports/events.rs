//! `events` import bridge: pubsub publishing and host-delivered notifications.

use crate::ferris::framework::types as wit_types;
use crate::host::{Capability, HostState};

use super::block_on;

impl crate::ferris::framework::events::Host for HostState {
    fn publish(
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
        block_on(async {
            self.api()
                .pubsub_publish(&channel, &event_type, &payload)
                .await
        })
    }

    fn notify(
        &mut self,
        to: String,
        channel: String,
        title: String,
        message: String,
    ) -> Result<(), wit_types::Error> {
        self.require(Capability::Notifications)?;
        block_on(async {
            self.api()
                .notification_send(&to, &channel, &title, &message)
                .await
        })
    }
}
