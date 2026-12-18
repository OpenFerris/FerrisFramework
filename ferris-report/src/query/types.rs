//! Report, column, filter and chart wire types.

use ferris_core::Value;
use serde::{Deserialize, Serialize};

/// A report column.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportColumn {
    pub fieldname: String,
    pub label: String,
    pub fieldtype: String,
    pub width: Option<u32>,
}

impl ReportColumn {
    pub fn new(
        fieldname: impl Into<String>,
        label: impl Into<String>,
        fieldtype: impl Into<String>,
    ) -> Self {
        Self {
            fieldname: fieldname.into(),
            label: label.into(),
            fieldtype: fieldtype.into(),
            width: None,
        }
    }
}

/// A report filter, bound to `:fieldname` placeholders in the query.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportFilter {
    pub fieldname: String,
    pub label: String,
    pub fieldtype: String,
    pub default: Option<Value>,
    pub options: Option<String>,
    pub reqd: bool,
}

impl ReportFilter {
    pub fn new(
        fieldname: impl Into<String>,
        label: impl Into<String>,
        fieldtype: impl Into<String>,
    ) -> Self {
        Self {
            fieldname: fieldname.into(),
            label: label.into(),
            fieldtype: fieldtype.into(),
            default: None,
            options: None,
            reqd: false,
        }
    }

    pub fn with_default(mut self, value: Value) -> Self {
        self.default = Some(value);
        self
    }

    pub fn required(mut self) -> Self {
        self.reqd = true;
        self
    }
}

/// Chart type for a report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChartType {
    Line,
    Bar,
    Pie,
    Percentage,
    Donut,
}

/// How to aggregate values within a chart group.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChartAggregate {
    Count,
    #[default]
    Sum,
    Average,
    Min,
    Max,
}

/// Optional chart configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartConfig {
    pub chart_type: ChartType,
    pub x_field: String,
    /// Value fields to aggregate. Empty means "count rows per label".
    pub y_fields: Vec<String>,
    #[serde(default)]
    pub aggregate: Option<ChartAggregate>,
}

/// One plotted series.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartDataset {
    pub name: String,
    pub values: Vec<f64>,
}

/// Chart-ready data derived from a [`ReportResult`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartData {
    pub chart_type: ChartType,
    pub labels: Vec<String>,
    pub datasets: Vec<ChartDataset>,
}

/// A parameterised SQL query report.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryReport {
    pub name: String,
    pub doctype: String,
    /// SQL using `:fieldname` placeholders. Never interpolate filter values.
    pub query: String,
    pub columns: Vec<ReportColumn>,
    pub filters: Vec<ReportFilter>,
    pub chart: Option<ChartConfig>,
}

/// Materialised report data.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportResult {
    pub columns: Vec<ReportColumn>,
    pub rows: Vec<Vec<Value>>,
}

impl ReportResult {
    pub fn total(&self) -> usize {
        self.rows.len()
    }
}

/// Status of a prepared (async) report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreparedReportStatus {
    Queued,
    Running,
    Completed,
    Failed,
}

impl PreparedReportStatus {
    /// Stable lowercase form used by the stored row and the wire.
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }

    /// Decode the stored form; an unknown value is a failed run, never a
    /// silently completed one.
    #[must_use]
    pub fn from_db_str(raw: &str) -> Self {
        match raw {
            "queued" => Self::Queued,
            "running" => Self::Running,
            "completed" => Self::Completed,
            _ => Self::Failed,
        }
    }

    /// Whether the run has stopped, successfully or not.
    #[must_use]
    pub fn is_terminal(&self) -> bool {
        matches!(self, Self::Completed | Self::Failed)
    }
}

/// Rows stored per page of a prepared report.
///
/// A big report is written in pages so a caller never loads the whole result to
/// read one screen, and the engine's 50k ceiling is still the upper bound.
pub const PREPARED_PAGE_SIZE: usize = 500;

/// A generated report persisted for later retrieval (Frappe's `Prepared Report`).
///
/// The row carries the run state; the rows live in the page table
/// (`PreparedStore`). `columns` is stored once, next to the definition, because
/// every page shares it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreparedReport {
    pub id: String,
    pub report: String,
    pub filters: Value,
    pub status: PreparedReportStatus,
    /// The account that asked for the run; the job executes as this user.
    pub created_by: String,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub started_at: Option<chrono::DateTime<chrono::Utc>>,
    pub finished_at: Option<chrono::DateTime<chrono::Utc>>,
    pub error: Option<String>,
    /// Rows materialised by the completed run.
    pub row_count: usize,
    /// Columns of the materialised result, empty until it completes.
    pub columns: Vec<ReportColumn>,
}

impl PreparedReport {
    /// Coarse run progress in percent, for a status bar: the report has four
    /// stages, not a per-row counter, so this is deliberately a stage value.
    #[must_use]
    pub fn progress(&self) -> u8 {
        match self.status {
            PreparedReportStatus::Queued => 0,
            PreparedReportStatus::Running => 50,
            PreparedReportStatus::Completed | PreparedReportStatus::Failed => 100,
        }
    }

    /// Total pages the stored result occupies.
    #[must_use]
    pub fn total_pages(&self) -> usize {
        self.row_count.div_ceil(PREPARED_PAGE_SIZE)
    }
}

/// One page of a prepared report's stored result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreparedReportPage {
    /// 1-based page number.
    pub page: usize,
    pub page_size: usize,
    pub total_rows: usize,
    pub total_pages: usize,
    pub columns: Vec<ReportColumn>,
    pub rows: Vec<Vec<Value>>,
}
