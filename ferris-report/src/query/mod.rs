//! Query reports: definition, safe parameter binding and execution.

mod chart;
mod engine;
mod filters;
mod prepare;
mod types;

pub use engine::{DEFAULT_QUERY_TIMEOUT, DEFAULT_ROW_LIMIT, MAX_ROW_LIMIT, ReportEngine};
pub use filters::declared_filters;
pub use prepare::PreparedStore;
pub use types::{
    ChartAggregate, ChartConfig, ChartData, ChartDataset, ChartType, PREPARED_PAGE_SIZE,
    PreparedReport, PreparedReportPage, PreparedReportStatus, QueryReport, ReportColumn,
    ReportFilter, ReportResult,
};

#[cfg(test)]
mod tests;
