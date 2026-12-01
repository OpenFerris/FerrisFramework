//! `jobs` import bridge: the app's cron schedules and one-shot jobs.

use crate::ferris::framework::jobs as wit_jobs;
use crate::ferris::framework::types::Error as WitError;
use crate::host::{Capability, HostState, JobState, ScheduleInfo};

use super::{classify, with_state};

impl crate::ferris::framework::jobs::Host for HostState {}

impl<T> crate::ferris::framework::jobs::HostWithStore<T> for wasmtime::component::HasSelf<HostState>
where
    T: 'static,
{
    async fn schedule(
        accessor: &wasmtime::component::Accessor<T, Self>,
        payload: String,
    ) -> Result<String, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Scheduler)?;
            Ok(state.call())
        })?;
        classify(call.api().scheduler_schedule(call.plugin(), &payload).await)
    }

    async fn enqueue(
        accessor: &wasmtime::component::Accessor<T, Self>,
        job_type: String,
        payload: String,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Scheduler)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .scheduler_enqueue(call.plugin(), &job_type, &payload)
                .await,
        )
    }

    async fn enqueue_id(
        accessor: &wasmtime::component::Accessor<T, Self>,
        job_type: String,
        payload: String,
    ) -> Result<String, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Scheduler)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .scheduler_enqueue_id(call.plugin(), &job_type, &payload)
                .await,
        )
    }

    async fn status(
        accessor: &wasmtime::component::Accessor<T, Self>,
        job_id: String,
    ) -> Result<wit_jobs::JobState, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Scheduler)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .scheduler_job_status(call.plugin(), &job_id)
                .await,
        )
        .map(JobState::into_wit)
    }

    async fn cancel(
        accessor: &wasmtime::component::Accessor<T, Self>,
        schedule_id: String,
    ) -> Result<(), WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Scheduler)?;
            Ok(state.call())
        })?;
        classify(
            call.api()
                .scheduler_cancel(call.plugin(), &schedule_id)
                .await,
        )
    }

    async fn list(
        accessor: &wasmtime::component::Accessor<T, Self>,
    ) -> Result<Vec<wit_jobs::ScheduleInfo>, WitError> {
        let call = with_state(accessor, |state| {
            state.require(Capability::Scheduler)?;
            Ok(state.call())
        })?;
        classify(call.api().scheduler_list(call.plugin()).await)
            .map(|schedules| schedules.into_iter().map(ScheduleInfo::into_wit).collect())
    }
}

impl ScheduleInfo {
    fn into_wit(self) -> wit_jobs::ScheduleInfo {
        wit_jobs::ScheduleInfo {
            id: self.id,
            job_name: self.job_name,
            cron: self.cron,
            enabled: self.enabled,
        }
    }
}

impl JobState {
    fn into_wit(self) -> wit_jobs::JobState {
        wit_jobs::JobState {
            id: self.id,
            status: self.status,
            error: self.error,
        }
    }
}
