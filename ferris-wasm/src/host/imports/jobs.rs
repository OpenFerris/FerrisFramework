//! `jobs` import bridge: the app's cron schedules and one-shot jobs.

use crate::ferris::framework::jobs as wit_jobs;
use crate::ferris::framework::types::Error as WitError;
use crate::host::{Capability, HostState, JobState, ScheduleInfo};

use super::block_on;

impl crate::ferris::framework::jobs::Host for HostState {
    fn schedule(&mut self, payload: String) -> Result<String, WitError> {
        self.require(Capability::Scheduler)?;
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().scheduler_schedule(&plugin, &payload).await })
    }

    fn enqueue(&mut self, job_type: String, payload: String) -> Result<(), WitError> {
        self.require(Capability::Scheduler)?;
        let plugin = self.plugin_name.clone();
        block_on(async {
            self.api()
                .scheduler_enqueue(&plugin, &job_type, &payload)
                .await
        })
    }

    fn enqueue_id(&mut self, job_type: String, payload: String) -> Result<String, WitError> {
        self.require(Capability::Scheduler)?;
        let plugin = self.plugin_name.clone();
        block_on(async {
            self.api()
                .scheduler_enqueue_id(&plugin, &job_type, &payload)
                .await
        })
    }

    fn status(&mut self, job_id: String) -> Result<wit_jobs::JobState, WitError> {
        self.require(Capability::Scheduler)?;
        let plugin = self.plugin_name.clone();
        block_on(async {
            self.api()
                .scheduler_job_status(&plugin, &job_id)
                .await
                .map(JobState::into_wit)
        })
    }

    fn cancel(&mut self, schedule_id: String) -> Result<(), WitError> {
        self.require(Capability::Scheduler)?;
        let plugin = self.plugin_name.clone();
        block_on(async { self.api().scheduler_cancel(&plugin, &schedule_id).await })
    }

    fn list(&mut self) -> Result<Vec<wit_jobs::ScheduleInfo>, WitError> {
        self.require(Capability::Scheduler)?;
        let plugin = self.plugin_name.clone();
        block_on(async {
            self.api()
                .scheduler_list(&plugin)
                .await
                .map(|schedules| schedules.into_iter().map(ScheduleInfo::into_wit).collect())
        })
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
