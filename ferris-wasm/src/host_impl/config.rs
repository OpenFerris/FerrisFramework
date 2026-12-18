//! `config` interface of [`HostApi`](crate::host::HostApi).

use super::RealHostApi;
use anyhow::Result;
use ferris_core::Value;
use ferris_db::sql::{Column, UpsertBuilder, UpsertSet};
use ferris_db::{Dialect, Stmt};

impl RealHostApi {
    // -- config -------------------------------------------------------------

    pub(super) async fn config_get(&self, plugin: &str, key: &str) -> Result<Option<String>> {
        let row = self
            .pool
            .fetch_optional(&Stmt::new(
                format!("SELECT value FROM {CONFIG_TABLE} WHERE plugin = ? AND key = ?"),
                vec![Value::from(plugin), Value::from(key)],
            ))
            .await?;
        Ok(row.and_then(|row| row.opt_str("value")))
    }

    pub(super) async fn config_set(&self, plugin: &str, key: &str, value: &str) -> Result<()> {
        let upsert = UpsertBuilder::new(self.pool.dialect(), CONFIG_TABLE)
            .values(vec![
                ("plugin", Value::from(plugin)),
                ("key", Value::from(key)),
                ("value", Value::from(value)),
            ])
            .conflict_on(["plugin", "key"])
            .on_update("value", UpsertSet::Value(Value::from(value)))
            .build()?;
        self.pool.upsert(upsert).await?;
        Ok(())
    }

    pub(super) async fn config_list(&self, plugin: &str) -> Result<Vec<String>> {
        let rows = self
            .pool
            .fetch_all(&Stmt::new(
                format!("SELECT key FROM {CONFIG_TABLE} WHERE plugin = ? ORDER BY key ASC"),
                vec![Value::from(plugin)],
            ))
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|row| row.opt_str("key"))
            .collect())
    }

    pub(super) async fn config_delete(&self, plugin: &str, key: &str) -> Result<()> {
        self.pool
            .execute(&Stmt::new(
                format!("DELETE FROM {CONFIG_TABLE} WHERE plugin = ? AND key = ?"),
                vec![Value::from(plugin), Value::from(key)],
            ))
            .await?;
        Ok(())
    }
}

/// The per-app config table. The `(plugin, key)` primary key namespaces one
/// app's `config` keys off every other's.
///
/// This crate owns the schema: the table is created here (and re-created
/// idempotently by the CLI before an app's `config.toml` is seeded), so the
/// name and the definition are published instead of being copied. Every other
/// writer imports them from here.
pub const CONFIG_TABLE: &str = "tabAppConfig";

/// The columns of [`CONFIG_TABLE`], as the host creates them.
///
/// A writer calls `ensure_table(CONFIG_TABLE, &config_table_columns())` rather
/// than spelling the definition again; a divergent copy is what lets one side
/// upsert into a shape the other did not create.
pub fn config_table_columns() -> Vec<Column> {
    vec![
        Column::new("plugin", "VARCHAR(255)")
            .primary_key()
            .not_null(),
        Column::new("key", "VARCHAR(255)").primary_key().not_null(),
        Column::new("value", "TEXT").not_null(),
    ]
}

/// The `CREATE TABLE IF NOT EXISTS` statement for [`CONFIG_TABLE`].
///
/// The dialect renders the quoting (and MySQL's `TEXT DEFAULT` widening), so
/// this is what the table is created with, not a parallel template. Prefer
/// `Db::ensure_table(CONFIG_TABLE, &config_table_columns())` when creating it:
/// that also takes the DDL lock and drops the "table absent" cache entry.
///
/// # Errors
///
/// The dialect rejects the definition (an invalid identifier, which the
/// constant and column names above make impossible).
pub fn config_table_ddl(dialect: Dialect) -> ferris_core::Result<String> {
    ferris_db::sql::create_table(dialect, CONFIG_TABLE, &config_table_columns())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The published DDL is the contract every writer links against: it must
    /// create [`CONFIG_TABLE`] itself, with the `(plugin, key)` key the upserts
    /// conflict on and the text `value` they store.
    #[test]
    fn the_config_ddl_creates_the_published_table() {
        let expected = concat!(
            r#"CREATE TABLE IF NOT EXISTS "tabAppConfig" ("#,
            r#""plugin" VARCHAR(255) NOT NULL, "#,
            r#""key" VARCHAR(255) NOT NULL, "#,
            r#""value" TEXT NOT NULL, "#,
            r#"PRIMARY KEY ("plugin", "key"))"#,
        );
        for dialect in [Dialect::SQLite, Dialect::Postgres] {
            let ddl = config_table_ddl(dialect).expect("the config DDL is valid");
            assert_eq!(ddl, expected, "{dialect:?}");
        }
        let mysql = config_table_ddl(Dialect::MySQL).expect("the config DDL is valid");
        assert_eq!(
            mysql,
            concat!(
                "CREATE TABLE IF NOT EXISTS `tabAppConfig` (",
                "`plugin` VARCHAR(255) NOT NULL, ",
                "`key` VARCHAR(255) NOT NULL, ",
                "`value` TEXT NOT NULL, ",
                "PRIMARY KEY (`plugin`, `key`))",
            )
        );
    }
}
