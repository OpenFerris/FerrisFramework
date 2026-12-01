//! `process` import bridge: programs the host runs on the app's behalf.
//!
//! `process` is specific: running a program executes host code, so declaring it
//! is the request and the grant. The child belongs to the host (the running
//! server's supervisor), never to the guest: the bridge only forwards, and a
//! runtime without a supervisor answers the typed `unsupported` failure.

use crate::ferris::framework::process as wit_process;
use crate::ferris::framework::types::Error as WitError;
use crate::host::{Capability, HostState, ProcessSpec};

use super::classify;

impl crate::ferris::framework::process::Host for HostState {
    async fn run(
        &mut self,
        spec: wit_process::ProcessSpec,
    ) -> Result<wit_process::ProcessOutput, WitError> {
        self.require(Capability::Process)?;
        let spec = ProcessSpec::from(spec);
        let plugin = self.plugin_name.clone();
        classify(self.api().process_run(&plugin, &spec).await).map(Into::into)
    }

    async fn spawn(&mut self, spec: wit_process::ProcessSpec) -> Result<String, WitError> {
        self.require(Capability::Process)?;
        let spec = ProcessSpec::from(spec);
        let plugin = self.plugin_name.clone();
        classify(self.api().process_spawn(&plugin, &spec).await)
    }

    async fn wait(&mut self, process_id: String) -> Result<wit_process::ProcessOutput, WitError> {
        self.require(Capability::Process)?;
        let plugin = self.plugin_name.clone();
        classify(self.api().process_wait(&plugin, &process_id).await).map(Into::into)
    }

    async fn kill(&mut self, process_id: String) -> Result<(), WitError> {
        self.require(Capability::Process)?;
        let plugin = self.plugin_name.clone();
        classify(self.api().process_kill(&plugin, &process_id).await)
    }
}
