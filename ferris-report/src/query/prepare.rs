//! Persistence for prepared (async) reports.
//!
//! A prepared report is two tables: the run row (`tab_prepared_report`) and its
//! materialised rows split into pages (`tab_prepared_report_page`). The split is
//! deliberate — one giant `TEXT` result would make every status check read the
//! whole report, and a 50k-row result is exactly what this vertical exists to
//! keep out of a request.
//!
//! The HTTP layer owns authorization; this module only persists and paginates.
//! The job (`crate::job`) is the only writer that moves a row past `Running`.

use ferris_core::{Error, Result, ValidationError, Value};
use ferris_db::{Row, Stmt, sql::Column};
use uuid::Uuid;

use super::types::{
    PREPARED_PAGE_SIZE, PreparedReport, PreparedReportPage, PreparedReportStatus, ReportResult,
};

/// Runs and their state.
const PREPARED: &str = "tab_prepared_report";

/// Materialised rows, one row per page.
const PREPARED_PAGE: &str = "tab_prepared_report_page";

/// Every column of [`PREPARED`], in one place.
fn prepared_table() -> Vec<Column> {
    vec![
        Column::new("id", "VARCHAR(255)").not_null().primary_key(),
        Column::new("report", "VARCHAR(255)").not_null(),
        Column::new("filters", "TEXT").not_null(),
        Column::new("status", "VARCHAR(32)").not_null(),
        Column::new("created_by", "VARCHAR(255)").not_null(),
        Column::new("created_at", "BIGINT").not_null(),
        Column::new("started_at", "BIGINT"),
        Column::new("finished_at", "BIGINT"),
        Column::new("error", "TEXT"),
        Column::new("row_count", "BIGINT").not_null(),
        Column::new("result_columns", "TEXT"),
    ]
}

/// Every column of [`PREPARED_PAGE`]. `row_data` keeps a JSON array so one page
/// is one row to read and write; `page_no` is 1-based.
fn page_table() -> Vec<Column> {
    vec![
        Column::new("id", "VARCHAR(255)").not_null().primary_key(),
        Column::new("prepared_report", "VARCHAR(255)").not_null(),
        Column::new("page_no", "BIGINT").not_null(),
        Column::new("row_data", "TEXT").not_null(),
    ]
}

/// The prepared-report store over one database.
#[derive(Clone)]
pub struct PreparedStore {
    db: ferris_db::Db,
}

// `ferris_core::Error` is the crate-wide taxonomy; boxing every store result
// would leak into the callers without shrinking anything they inspect.
#[allow(clippy::result_large_err)]
impl PreparedStore {
    #[must_use]
    pub const fn new(db: ferris_db::Db) -> Self {
        Self { db }
    }

    /// Create both tables. Idempotent; a fresh install that only lists prepared
    /// reports must not fail because nothing was prepared yet.
    ///
    /// # Errors
    ///
    /// Database errors from the two `CREATE TABLE IF NOT EXISTS` statements.
    pub async fn init(&self) -> Result<()> {
        self.db.ensure_table(PREPARED, &prepared_table()).await?;
        self.db.ensure_table(PREPARED_PAGE, &page_table()).await
    }

    /// Store a new queued run and return it.
    ///
    /// # Errors
    ///
    /// Database errors from the insert.
    pub async fn create(
        &self,
        report: &str,
        filters: &Value,
        created_by: &str,
    ) -> Result<PreparedReport> {
        let prepared = PreparedReport {
            id: Uuid::new_v4().to_string(),
            report: report.to_string(),
            filters: filters.clone(),
            status: PreparedReportStatus::Queued,
            created_by: created_by.to_string(),
            created_at: chrono::Utc::now(),
            started_at: None,
            finished_at: None,
            error: None,
            row_count: 0,
            columns: Vec::new(),
        };
        let table = self.table(PREPARED)?;
        let filters = json_text(&prepared.filters)?;
        self.db
            .execute(&Stmt::new(
                format!(
                    "INSERT INTO {table} \
                     (id, report, filters, status, created_by, created_at, started_at, \
                      finished_at, error, row_count, result_columns) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ),
                vec![
                    Value::from(prepared.id.as_str()),
                    Value::from(prepared.report.as_str()),
                    Value::from(filters.as_str()),
                    Value::from(prepared.status.as_str()),
                    Value::from(prepared.created_by.as_str()),
                    Value::from(prepared.created_at.timestamp()),
                    Value::Null,
                    Value::Null,
                    Value::Null,
                    Value::from(0_i64),
                    Value::Null,
                ],
            ))
            .await?;
        Ok(prepared)
    }

    /// One run, or `None` when it was never created or was cancelled.
    ///
    /// # Errors
    ///
    /// Database or decoding errors.
    pub async fn get(&self, id: &str) -> Result<Option<PreparedReport>> {
        let table = self.table(PREPARED)?;
        let row = self
            .db
            .fetch_optional(&Stmt::new(
                format!("SELECT * FROM {table} WHERE id = ?"),
                vec![Value::from(id)],
            ))
            .await?;
        row.as_ref().map(prepared_from_row).transpose()
    }

    /// The most recent prepared reports, newest first.
    ///
    /// # Errors
    ///
    /// Database or decoding errors.
    #[allow(clippy::result_large_err)] // the crate-wide taxonomy; boxing leaks into callers
    pub async fn list(&self, limit: usize) -> Result<Vec<PreparedReport>> {
        let table = self.table(PREPARED)?;
        let rows = self
            .db
            .fetch_all(&Stmt::new(
                format!("SELECT * FROM {table} ORDER BY created_at DESC LIMIT ?"),
                vec![Value::from(i64::try_from(limit).unwrap_or(i64::MAX))],
            ))
            .await?;
        rows.iter().map(prepared_from_row).collect()
    }

    /// Mark a queued (or recovered) run as running.
    ///
    /// Returns `false` when the row is gone (cancelled) or already finished, so
    /// the job knows there is nothing to execute.
    ///
    /// # Errors
    ///
    /// Database errors from the update.
    pub async fn claim(&self, id: &str) -> Result<bool> {
        let table = self.table(PREPARED)?;
        let now = chrono::Utc::now().timestamp();
        let affected = self
            .db
            .execute(&Stmt::new(
                format!(
                    "UPDATE {table} SET status = ?, started_at = COALESCE(started_at, ?) \
                     WHERE id = ? AND status IN (?, ?)"
                ),
                vec![
                    Value::from(PreparedReportStatus::Running.as_str()),
                    Value::from(now),
                    Value::from(id),
                    Value::from(PreparedReportStatus::Queued.as_str()),
                    Value::from(PreparedReportStatus::Running.as_str()),
                ],
            ))
            .await?;
        Ok(!affected.is_empty())
    }

    /// Persist a completed result, replacing any pages from an earlier attempt.
    ///
    /// # Errors
    ///
    /// Database or JSON-encoding errors. On failure the pages written so far are
    /// removed before the error propagates, so the row never claims pages it does
    /// not have.
    pub async fn complete(&self, id: &str, result: &ReportResult) -> Result<()> {
        self.clear_pages(id).await?;
        let page_table = self.table(PREPARED_PAGE)?;
        for (index, rows) in result.rows.chunks(PREPARED_PAGE_SIZE).enumerate() {
            let page_no = i64::try_from(index + 1).unwrap_or(i64::MAX);
            let data = serde_json::to_string(rows).map_err(|error| {
                Error::Validation(ValidationError::Invalid(format!(
                    "prepared report rows cannot be encoded: {error}"
                )))
            })?;
            let page_id = format!("{id}:{page_no}");
            self.db
                .execute(&Stmt::new(
                    format!(
                        "INSERT INTO {page_table} (id, prepared_report, page_no, row_data) \
                         VALUES (?, ?, ?, ?)"
                    ),
                    vec![
                        Value::from(page_id.as_str()),
                        Value::from(id),
                        Value::from(page_no),
                        Value::from(data.as_str()),
                    ],
                ))
                .await?;
        }

        let table = self.table(PREPARED)?;
        let columns = serde_json::to_string(&result.columns).map_err(|error| {
            Error::Validation(ValidationError::Invalid(format!(
                "prepared report columns cannot be encoded: {error}"
            )))
        })?;
        let affected = self
            .db
            .execute(&Stmt::new(
                format!(
                    "UPDATE {table} SET status = ?, row_count = ?, result_columns = ?, \
                     finished_at = ?, error = NULL WHERE id = ?"
                ),
                vec![
                    Value::from(PreparedReportStatus::Completed.as_str()),
                    Value::from(i64::try_from(result.rows.len()).unwrap_or(i64::MAX)),
                    Value::from(columns.as_str()),
                    Value::from(chrono::Utc::now().timestamp()),
                    Value::from(id),
                ],
            ))
            .await?;
        if affected.is_empty() {
            // The run was cancelled while it executed: drop what it wrote so no
            // orphan page survives its parent.
            self.clear_pages(id).await?;
        }
        Ok(())
    }

    /// Mark a run as failed with the error the user must see.
    ///
    /// # Errors
    ///
    /// Database errors from clearing the pages or updating the row.
    pub async fn fail(&self, id: &str, error: &str) -> Result<()> {
        self.clear_pages(id).await?;
        let table = self.table(PREPARED)?;
        self.db
            .execute(&Stmt::new(
                format!(
                    "UPDATE {table} SET status = ?, error = ?, row_count = 0, result_columns = NULL, \
                     finished_at = ? WHERE id = ?"
                ),
                vec![
                    Value::from(PreparedReportStatus::Failed.as_str()),
                    Value::from(error),
                    Value::from(chrono::Utc::now().timestamp()),
                    Value::from(id),
                ],
            ))
            .await?;
        Ok(())
    }

    /// Cancel a run by deleting it and its pages.
    ///
    /// A running job notices the missing row when it claims or writes and stops;
    /// there is no second state to reconcile.
    ///
    /// # Errors
    ///
    /// Database errors from either delete.
    pub async fn delete(&self, id: &str) -> Result<bool> {
        self.clear_pages(id).await?;
        let table = self.table(PREPARED)?;
        let affected = self
            .db
            .execute(&Stmt::new(
                format!("DELETE FROM {table} WHERE id = ?"),
                vec![Value::from(id)],
            ))
            .await?;
        Ok(!affected.is_empty())
    }

    /// One page of a completed result. A page outside the stored range is
    /// `None`, which the HTTP layer answers as a `404` instead of an empty page.
    ///
    /// # Errors
    ///
    /// Database or decoding errors.
    pub async fn page(
        &self,
        prepared: &PreparedReport,
        page: usize,
    ) -> Result<Option<PreparedReportPage>> {
        let total_pages = prepared.total_pages();
        if page == 0 || page > total_pages {
            return Ok(None);
        }
        let table = self.table(PREPARED_PAGE)?;
        let row = self
            .db
            .fetch_optional(&Stmt::new(
                format!("SELECT row_data FROM {table} WHERE prepared_report = ? AND page_no = ?"),
                vec![
                    Value::from(prepared.id.as_str()),
                    Value::from(i64::try_from(page).unwrap_or(i64::MAX)),
                ],
            ))
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let rows: Vec<Vec<Value>> = row.json("row_data")?.as_array().map_or_else(
            || {
                Err(Error::Validation(ValidationError::Invalid(
                    "prepared report page is not a row array".to_string(),
                )))
            },
            |items| {
                items
                    .iter()
                    .map(|item| {
                        item.as_array().cloned().ok_or_else(|| {
                            Error::Validation(ValidationError::Invalid(
                                "prepared report row is not an array".to_string(),
                            ))
                        })
                    })
                    .collect()
            },
        )?;
        Ok(Some(PreparedReportPage {
            page,
            page_size: PREPARED_PAGE_SIZE,
            total_rows: prepared.row_count,
            total_pages,
            columns: prepared.columns.clone(),
            rows,
        }))
    }

    async fn clear_pages(&self, id: &str) -> Result<()> {
        let table = self.table(PREPARED_PAGE)?;
        self.db
            .execute(&Stmt::new(
                format!("DELETE FROM {table} WHERE prepared_report = ?"),
                vec![Value::from(id)],
            ))
            .await
            .map(|_| ())
    }

    fn table(&self, name: &str) -> Result<String> {
        Ok(ferris_db::sql::Ident::new(name)?.quote(self.db.dialect()))
    }
}

#[allow(clippy::result_large_err)] // the crate-wide taxonomy; see the `PreparedStore` note
fn json_text(value: &Value) -> Result<String> {
    serde_json::to_string(value).map_err(|error| {
        Error::Validation(ValidationError::Invalid(format!(
            "prepared report filters cannot be encoded: {error}"
        )))
    })
}

fn timestamp_to_datetime(ts: i64) -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from_timestamp(ts, 0).unwrap_or_else(chrono::Utc::now)
}

fn opt_timestamp(row: &Row, name: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    row.opt_i64(name).map(timestamp_to_datetime)
}

/// Decode one `tab_prepared_report` row.
// `Error` is the crate-wide error type; see the note on `list`.
#[allow(clippy::result_large_err)]
fn prepared_from_row(row: &Row) -> Result<PreparedReport> {
    Ok(PreparedReport {
        id: row.str("id")?,
        report: row.str("report")?,
        filters: row.json("filters")?,
        status: PreparedReportStatus::from_db_str(&row.str("status")?),
        created_by: row.str("created_by")?,
        created_at: timestamp_to_datetime(row.i64("created_at")?),
        started_at: opt_timestamp(row, "started_at"),
        finished_at: opt_timestamp(row, "finished_at"),
        error: row.opt_str("error"),
        row_count: usize::try_from(row.i64("row_count")?.max(0)).unwrap_or(usize::MAX),
        columns: row
            .opt_str("result_columns")
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
    })
}
