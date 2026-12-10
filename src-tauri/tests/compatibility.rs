use project_hub_core::{
    common,
    database::{Database, APPLICATION_ID, MIGRATIONS, SCHEMA_VERSION},
    service::Service,
};
use rusqlite::{types::Value as SqlValue, Connection};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

fn old_database(file: &Path, version: usize, expected: &Value) {
    let conn = Connection::open(file).unwrap();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    for sql in MIGRATIONS.iter().take(version) {
        conn.execute_batch(sql).unwrap();
    }
    conn.pragma_update(None, "user_version", version).unwrap();
    conn.pragma_update(None, "application_id", APPLICATION_ID)
        .unwrap();
    for (table, rows) in expected["tables"].as_object().unwrap() {
        for row in rows.as_array().unwrap() {
            let fields = row.as_object().unwrap();
            let names: Vec<_> = fields
                .keys()
                .map(|k| format!("\"{}\"", if k == "__rowid" { "rowid" } else { k }))
                .collect();
            let values: Vec<SqlValue> = fields
                .values()
                .map(|v| match v {
                    Value::Null => SqlValue::Null,
                    Value::String(v) => SqlValue::Text(v.clone()),
                    Value::Number(v) => SqlValue::Integer(v.as_i64().unwrap()),
                    _ => panic!("unexpected old SQLite field"),
                })
                .collect();
            conn.execute(
                &format!(
                    "INSERT INTO \"{table}\"({}) VALUES({})",
                    names.join(","),
                    vec!["?"; names.len()].join(",")
                ),
                rusqlite::params_from_iter(values),
            )
            .unwrap();
        }
    }
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    assert!(common::all(&conn, "PRAGMA foreign_key_check", [])
        .unwrap()
        .is_empty());
    conn.close().unwrap();
}
#[test]
fn old_typescript_v4_v5_data_and_cached_requests_survive_rust_migration() {
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let unit = workspace.join("artifacts/tmp/tauri/unit");
    fs::create_dir_all(&unit).unwrap();
    for (version, fixture) in [
        (4, include_str!("../../tests/fixtures/tauri/legacy-v4.json")),
        (5, include_str!("../../tests/fixtures/tauri/legacy-v5.json")),
    ] {
        let expected: Value = serde_json::from_str(fixture).unwrap();
        let work = tempfile::tempdir_in(&unit).unwrap();
        let source = work.path().join("original.sqlite");
        old_database(&source, version, &expected);
        let source_bytes = fs::read(&source).unwrap();
        let candidate = work.path().join("candidate.sqlite");
        fs::copy(&source, &candidate).unwrap();
        let mut service = Service::new(Database::open(&candidate).unwrap());
        for command in expected["replay"].as_array().unwrap() {
            let channel = command["channel"].as_str().unwrap();
            let actual = service
                .dispatch(channel, command["input"].clone())
                .unwrap_or_else(|e| panic!("v{version} {channel}: {e}"));
            let mut expected_result = command["expected"].clone();
            if channel == "flow:record" {
                // 旧回执原字节仍保留；API 只补齐新增字段，不重新生成证据或猜测旧修订号。
                expected_result["execution_id"] = expected_result["id"].clone();
                for field in ["verification_id", "acceptance_id", "task_revision"] {
                    expected_result[field] = Value::Null;
                }
            }
            assert_eq!(actual, expected_result, "legacy retry result for {channel}");
        }
        let assert_preserved = |conn: &Connection, restored: bool| {
            for (table, rows) in expected["tables"].as_object().unwrap() {
                let sql = format!("SELECT rowid AS __rowid,* FROM \"{}\" ORDER BY rowid", table.replace('"', "\"\""));
                let mut actual = common::all(conn, &sql, []).unwrap();
                if restored {
                    if table == "app_settings" {
                        actual.retain(|row| row["key"] != "restore_revision_watermark");
                    }
                    if matches!(table.as_str(), "projects" | "project_phases" | "tasks" | "requirements" | "decisions") {
                        for (row, old) in actual.iter_mut().zip(rows.as_array().unwrap()) {
                            assert!(row["revision"].as_i64().unwrap() > old["revision"].as_i64().unwrap());
                            row["revision"] = old["revision"].clone();
                        }
                    }
                }
                assert_eq!(serde_json::to_value(actual).unwrap(), *rows,
                    "v{version} preserved table {table}, including rowid/history/body/receipt bytes");
            }
        };
        assert_preserved(service.database.connection().unwrap(), false);
        if version == 5 {
            // Upgrade a v5 copy, then preserve legacy content through backup and restore.
            let history = service
                .dispatch("history:executions", serde_json::json!({}))
                .unwrap();
            let pending = service
                .dispatch("history:pending-acceptance", serde_json::json!({}))
                .unwrap();
            for execution in history["items"].as_array().unwrap() {
                service
                    .dispatch(
                        "flow:detail",
                        serde_json::json!({
                            "project_id": execution["project_id"], "task_id": execution["task_id"]
                        }),
                    )
                    .unwrap();
            }
            fs::create_dir(work.path().join("backups")).unwrap();
            let backup = service
                .data
                .backup(&mut service.database, &work.path().join("backups"))
                .unwrap();
            assert_eq!(backup["manifest"]["schema_version"], SCHEMA_VERSION);
            assert_eq!(backup["manifest"]["app_version"], env!("CARGO_PKG_VERSION"));
            service
                .dispatch(
                    "settings:set-startup-note",
                    serde_json::json!({"note":"恢复应移除此备份后写入"}),
                )
                .unwrap();
            let preview = service
                .data
                .prepare_restore(
                    &mut service.database,
                    Path::new(backup["directory"].as_str().unwrap()),
                )
                .unwrap();
            service
                .data
                .restore(&mut service.database, preview["token"].as_str().unwrap())
                .unwrap();
            service.database.close().unwrap();
            service = Service::new(Database::open(&candidate).unwrap());
            assert_eq!(
                service
                    .dispatch("history:executions", serde_json::json!({}))
                    .unwrap(),
                history
            );
            assert_eq!(
                service
                    .dispatch("history:pending-acceptance", serde_json::json!({}))
                    .unwrap(),
                pending
            );
            assert_eq!(
                service
                    .database
                    .connection()
                    .unwrap()
                    .pragma_query_value::<i64, _>(None, "user_version", |row| row.get(0))
                    .unwrap(),
                SCHEMA_VERSION
            );
            assert_preserved(service.database.connection().unwrap(), true);
        }
        assert_eq!(
            fs::read(&source).unwrap(),
            source_bytes,
            "original fixture must not be upgraded"
        );
    }
}
