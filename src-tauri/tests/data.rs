// Compile the worker-owned module without changing the shared lib.rs wiring.
pub use project_hub_core::{database, error, paths};
mod data {
    include!("../src/data.rs");

    #[cfg(test)]
    mod tests {
        use super::*;
        use crate::database::{APPLICATION_ID, MIGRATIONS, SCHEMA_VERSION};
        use rusqlite::params;
        use tempfile::TempDir;

        fn fixture() -> TempDir {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join("artifacts/tmp/tauri/data");
            fs::create_dir_all(&root).unwrap();
            tempfile::Builder::new()
                .prefix("数据-🙂-")
                .tempdir_in(root)
                .unwrap()
        }
        fn setup(root: &Path) -> (Database, DataManager) {
            let db = Database::open(&root.join("live/project-hub.sqlite")).unwrap();
            note(&db, "备份值🙂");
            (db, DataManager::new("0.1.0-test"))
        }
        fn note(db: &Database, value: &str) {
            db.connection().unwrap().execute(
                "INSERT INTO app_settings(key,value,updated_at) VALUES ('startup_note',?1,'now') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [value],
            ).unwrap();
        }
        fn read_note(db: &Database) -> String {
            db.connection()
                .unwrap()
                .query_row(
                    "SELECT value FROM app_settings WHERE key='startup_note'",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
        }
        fn backup_dir(info: &Value) -> PathBuf {
            PathBuf::from(info["directory"].as_str().unwrap())
        }
        fn work(db: &Database) -> PathBuf {
            let root = db.file.parent().unwrap().join("restore-work");
            let mut entries: Vec<_> = fs::read_dir(root)
                .unwrap()
                .map(|e| e.unwrap().path())
                .collect();
            entries.sort();
            assert_eq!(entries.len(), 1);
            entries.remove(0)
        }
        fn marker(db: &Database) -> PathBuf {
            db.file.parent().unwrap().join("restore-state.json")
        }
        fn manifest_write(dir: &Path, value: &Value) {
            fs::write(
                dir.join("manifest.json"),
                serde_json::to_vec(value).unwrap(),
            )
            .unwrap();
        }
        fn refresh_hash(dir: &Path, value: &mut Value) {
            value["database_sha256"] = json!(sha256(&dir.join("database.sqlite")).unwrap());
            manifest_write(dir, value);
        }
        fn assert_storage<T: std::fmt::Debug>(result: AppResult<T>) {
            assert_eq!(result.unwrap_err().code, "STORAGE_ERROR");
        }

        #[test]
        fn backup_is_unique_consistent_includes_wal_and_only_lists_source_references() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let external = root.path().join("外部项目源码");
            fs::create_dir(&external).unwrap();
            fs::write(external.join("secret-source.txt"), b"must not be copied").unwrap();
            db.connection().unwrap().execute(
                "INSERT INTO projects(id,name,directory,created_at,updated_at) VALUES (?1,'引用',?2,'now','now')",
                params![Uuid::new_v4().to_string(), external.to_str().unwrap()],
            ).unwrap();
            db.connection()
                .unwrap()
                .pragma_update(None, "wal_autocheckpoint", 0)
                .unwrap();
            note(&db, "WAL 中已提交的最新值");
            let first = manager.backup(&mut db, root.path()).unwrap();
            let second = manager.backup(&mut db, root.path()).unwrap();
            assert_ne!(first["directory"], second["directory"]);
            let dir = backup_dir(&first);
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
            assert_eq!(first["manifest"]["format"], 1);
            assert_eq!(first["manifest"]["schema_version"], SCHEMA_VERSION);
            assert_eq!(first["manifest"]["app_version"], "0.1.0-test");
            assert_eq!(
                first["manifest"]["references"],
                json!([external.to_str().unwrap()])
            );
            assert_eq!(
                first["manifest"]["database_sha256"],
                sha256(&dir.join("database.sqlite")).unwrap()
            );
            assert_eq!(
                validate_file(&dir.join("database.sqlite")).unwrap(),
                SCHEMA_VERSION
            );
            let snapshot = Database::open(&dir.join("database.sqlite")).unwrap();
            assert_eq!(read_note(&snapshot), "WAL 中已提交的最新值");
            note(&db, "备份之后");
            assert_eq!(read_note(&snapshot), "WAL 中已提交的最新值");
            assert_eq!(
                fs::read(external.join("secret-source.txt")).unwrap(),
                b"must not be copied"
            );
        }

        #[test]
        fn backup_lists_verification_references_once_without_parsing_or_copying_them() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            db.connection().unwrap().execute_batch(
                "INSERT INTO projects(id,name,directory,created_at,updated_at) VALUES ('p','引用项目','source/reference','now','now');
                 INSERT INTO tasks(id,project_id,title,created_at,updated_at) VALUES ('t','p','任务','now','now');
                 INSERT INTO executions(id,project_id,task_id,work_epoch,actor,outcome,summary,state,created_at)
                   VALUES ('e','p','t',1,'fixture','SUCCESS','summary','state','now');
                 INSERT INTO verifications(id,execution_id,method,scope,command,state,passed,covers_scope,notes,\"references\",created_at)
                   VALUES ('v1','e','TEST','scope','command','state',1,1,'note','source/reference','now'),
                          ('v2','e','MANUAL','scope','command','state',1,1,'note','evidence/report.txt','now'),
                          ('v3','e','MANUAL','scope','command','state',1,1,'note','evidence/report.txt','now');"
            ).unwrap();
            let info = manager.backup(&mut db, root.path()).unwrap();
            assert_eq!(
                info["manifest"]["references"],
                json!(["source/reference", "evidence/report.txt"])
            );
            assert_eq!(fs::read_dir(backup_dir(&info)).unwrap().count(), 2);
        }
        #[test]
        fn backup_with_large_references_can_be_restored_without_losing_values() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            db.connection().unwrap().execute_batch(
                "INSERT INTO projects(id,name,created_at,updated_at) VALUES ('p','项目','now','now');
                 INSERT INTO tasks(id,project_id,title,created_at,updated_at) VALUES ('t','p','任务','now','now');
                 INSERT INTO executions(id,project_id,task_id,work_epoch,actor,outcome,summary,state,created_at)
                   VALUES ('e','p','t',1,'fixture','SUCCESS','summary','state','now');"
            ).unwrap();
            let reference = "证".repeat(9_000);
            let conn = db.connection().unwrap();
            for index in 0..80 {
                conn.execute(
                    "INSERT INTO verifications(id,execution_id,method,scope,command,state,passed,covers_scope,notes,\"references\",created_at)
                       VALUES (?1,'e','TEST','scope','command','state',1,1,'note',?2,'now')",
                    params![format!("v{index}"), format!("{index}{reference}")],
                ).unwrap();
            }
            let info = manager.backup(&mut db, root.path()).unwrap();
            let directory = backup_dir(&info);
            assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
            assert_eq!(info["manifest"]["format"], 2);
            assert_eq!(info["manifest"]["references"], json!({"count": 80}));
            db.connection().unwrap().execute("DELETE FROM verifications", []).unwrap();
            let preview = manager.prepare_restore(&mut db, &directory).unwrap();
            assert_eq!(preview["manifest"], info["manifest"]);
            manager.restore(&mut db, preview["token"].as_str().unwrap()).unwrap();
            db.close().unwrap();
            db = Database::open(&db.file).unwrap();
            let mut query = db.connection().unwrap()
                .prepare("SELECT \"references\" FROM verifications ORDER BY rowid").unwrap();
            let restored: Vec<String> = query.query_map([], |row| row.get(0)).unwrap()
                .collect::<Result<_, _>>().unwrap();
            let expected: Vec<_> = (0..80).map(|index| format!("{index}{reference}")).collect();
            assert_eq!(restored, expected);
        }

        #[test]
        fn reference_read_failure_leaves_no_partial_backup() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            db.connection().unwrap().execute(
                "INSERT INTO projects(id,name,directory,created_at,updated_at) VALUES ('p','项目',CAST(x'80' AS TEXT),'now','now')", [],
            ).unwrap();
            let destination = root.path().join("backups");
            fs::create_dir(&destination).unwrap();
            fs::write(destination.join("keep.txt"), "existing file").unwrap();
            assert_storage(manager.backup(&mut db, &destination));
            assert_eq!(fs::read_dir(&destination).unwrap().count(), 1);
            assert_eq!(fs::read_to_string(destination.join("keep.txt")).unwrap(), "existing file");
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn restore_replaces_all_data_keeps_latest_recovery_and_persists_after_reopen() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            assert_eq!(preview["manifest"], info["manifest"]);
            assert!(preview["replaces"].as_str().unwrap().contains("不是合并"));
            note(&db, "预览之后、恢复之前的最新值");
            db.connection().unwrap().execute(
                "INSERT INTO projects(id,name,created_at,updated_at) VALUES (?1,'应被替换','now','now')",
                [Uuid::new_v4().to_string()],
            ).unwrap();
            let token = preview["token"].as_str().unwrap();
            let restored = manager.restore(&mut db, token).unwrap();
            assert_eq!(read_note(&db), "备份值🙂");
            assert_eq!(
                db.connection()
                    .unwrap()
                    .query_row("SELECT count(*) FROM projects", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert!(!marker(&db).exists());
            let recovery = PathBuf::from(restored["recovery_directory"].as_str().unwrap())
                .join("recovery.sqlite");
            let old = Database::open(&recovery).unwrap();
            assert_eq!(read_note(&old), "预览之后、恢复之前的最新值");
            assert!(manager.restore(&mut db, token).is_err());
            db.close().unwrap();
            db = Database::open(&db.file).unwrap();
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn restore_rejects_stale_task_writes_even_when_the_backup_revision_matched() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let empty = backup_dir(&manager.backup(&mut db, root.path()).unwrap());
            let project = Uuid::new_v4().to_string();
            let task = Uuid::new_v4().to_string();
            let conn = db.connection().unwrap();
            conn.execute(
                "INSERT INTO projects(id,name,created_at,updated_at) VALUES (?1,'项目','now','now')",
                [&project],
            ).unwrap();
            conn.execute(
                "INSERT INTO tasks(id,project_id,title,created_at,updated_at) VALUES (?1,?2,'任务','now','now')",
                [&task, &project],
            ).unwrap();
            let backup = backup_dir(&manager.backup(&mut db, root.path()).unwrap());
            let mut request = json!({"request_id":Uuid::new_v4().to_string(),"project_id":project,"task_id":task,
                "expected_revision":1,"status":"IN_PROGRESS"});
            for directory in [&backup, &empty, &backup] {
                let preview = manager.prepare_restore(&mut db, directory).unwrap();
                manager.restore(&mut db, preview["token"].as_str().unwrap()).unwrap();
                if directory == &empty { continue; }
                db.close().unwrap();
                db = Database::open(&db.file).unwrap();
                let conn = db.conn.as_mut().unwrap();
                let error = project_hub_core::projects::dispatch(
                    conn, "projects:task-transition", request.clone(),
                ).unwrap_err();
                assert_eq!(error.code, "CONFLICT");
                let (revision, status): (i64, String) = conn.query_row(
                    "SELECT revision,status FROM tasks WHERE id=?1", [&task],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                ).unwrap();
                assert_eq!(status, "PLANNED");
                request["expected_revision"] = json!(revision);
            }
            let conn = db.conn.as_mut().unwrap();
            let result = project_hub_core::projects::dispatch(
                conn, "projects:task-transition", request.clone(),
            ).unwrap();
            let request_id = request["request_id"].as_str().unwrap();
            assert_eq!(project_hub_core::common::mutation_receipt(
                conn, "task.transition", request_id, &project, Some(&task),
            ).unwrap(), result);
            assert_eq!(project_hub_core::common::mutation_receipt(
                conn, "task.transition", request_id, &project, None,
            ).unwrap_err().code, "NOT_FOUND");
        }

        #[test]
        fn preview_is_private_and_does_not_follow_changes_to_selected_backup() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let dir = backup_dir(&info);
            let preview = manager.prepare_restore(&mut db, &dir).unwrap();
            fs::write(dir.join("database.sqlite"), b"changed after preview").unwrap();
            fs::write(dir.join("manifest.json"), b"changed after preview").unwrap();
            note(&db, "当前值");
            manager
                .restore(&mut db, preview["token"].as_str().unwrap())
                .unwrap();
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn old_token_and_cross_database_token_cannot_switch_data() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let first = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            let first_workspace = work(&db);
            let second = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            assert!(!first_workspace.exists());
            assert!(work(&db).join("candidate.sqlite").is_file());
            assert_eq!(
                manager
                    .restore(&mut db, first["token"].as_str().unwrap())
                    .unwrap_err()
                    .code,
                "INVALID_INPUT"
            );
            let mut other = Database::open(&root.path().join("other/database.sqlite")).unwrap();
            note(&other, "另一个库");
            assert!(manager
                .restore(&mut other, second["token"].as_str().unwrap())
                .is_err());
            assert_eq!(read_note(&other), "另一个库");
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn malformed_missing_oversized_and_unsupported_manifests_are_storage_errors() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let dir = backup_dir(&info);
            for (key, value) in [
                ("format", json!(2)),
                ("schema_version", json!(999)),
                ("schema_version", json!(0)),
                ("schema_version", json!(4.5)),
                ("created_at", json!("yesterday")),
                ("app_version", json!("")),
                ("database_sha256", json!("ABC")),
                ("references", json!([3])),
                ("unknown_field", json!(true)),
            ] {
                let mut bad = info["manifest"].clone();
                bad[key] = value;
                manifest_write(&dir, &bad);
                assert_storage(manager.prepare_restore(&mut db, &dir));
            }
            fs::write(dir.join("manifest.json"), b"{").unwrap();
            assert_storage(manager.prepare_restore(&mut db, &dir));
            fs::write(dir.join("manifest.json"), vec![b' '; 2 * 1024 * 1024 + 1]).unwrap();
            assert_storage(manager.prepare_restore(&mut db, &dir));
            fs::remove_file(dir.join("manifest.json")).unwrap();
            assert_storage(manager.prepare_restore(&mut db, &dir));
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn checksum_schema_and_application_id_are_checked_before_live_changes() {
            for case in ["checksum", "schema", "application", "corrupt"] {
                let root = fixture();
                let (mut db, mut manager) = setup(root.path());
                let info = manager.backup(&mut db, root.path()).unwrap();
                let dir = backup_dir(&info);
                let mut manifest = info["manifest"].clone();
                match case {
                    "checksum" => fs::write(dir.join("database.sqlite"), b"tampered").unwrap(),
                    "schema" => {
                        manifest["schema_version"] = json!(4);
                        manifest_write(&dir, &manifest);
                    }
                    "application" => {
                        let conn = Connection::open(dir.join("database.sqlite")).unwrap();
                        conn.pragma_update(None, "application_id", 123).unwrap();
                        conn.close().unwrap();
                        refresh_hash(&dir, &mut manifest);
                    }
                    "corrupt" => {
                        fs::write(dir.join("database.sqlite"), b"not sqlite").unwrap();
                        refresh_hash(&dir, &mut manifest);
                    }
                    _ => unreachable!(),
                }
                assert_storage(manager.prepare_restore(&mut db, &dir));
                assert_eq!(read_note(&db), "备份值🙂", "{case}");
                assert!(!marker(&db).exists());
                let work_root = db.file.parent().unwrap().join("restore-work");
                assert_eq!(fs::read_dir(work_root).unwrap().count(), 0, "{case}");
            }
        }

        #[test]
        fn v4_preview_upgrades_only_its_private_copy() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let dir = root.path().join("v4-backup");
            fs::create_dir(&dir).unwrap();
            let file = dir.join("database.sqlite");
            let conn = Connection::open(&file).unwrap();
            for sql in &MIGRATIONS[..4] {
                conn.execute_batch(sql).unwrap();
            }
            conn.pragma_update(None, "application_id", APPLICATION_ID)
                .unwrap();
            conn.pragma_update(None, "user_version", 4).unwrap();
            conn.execute(
                "INSERT INTO app_settings VALUES ('startup_note','旧 v4🙂','then')",
                [],
            )
            .unwrap();
            conn.close().unwrap();
            let bytes = fs::read(&file).unwrap();
            manifest_write(
                &dir,
                &json!({"format":1,"schema_version":4,"app_version":"old","created_at":"2026-11-01T00:00:00.000Z","database_sha256":sha256(&file).unwrap(),"references":[]}),
            );
            let preview = manager.prepare_restore(&mut db, &dir).unwrap();
            assert_eq!(preview["manifest"]["schema_version"], 4);
            assert_eq!(fs::read(&file).unwrap(), bytes);
            assert_eq!(validate_file(&file).unwrap(), 4);
            assert_eq!(
                validate_file(&work(&db).join("candidate.sqlite")).unwrap(),
                SCHEMA_VERSION
            );
            assert_eq!(read_note(&db), "备份值🙂");
            manager
                .restore(&mut db, preview["token"].as_str().unwrap())
                .unwrap();
            assert_eq!(read_note(&db), "旧 v4🙂");
            assert_eq!(inspect(db.connection().unwrap(), false).unwrap(), SCHEMA_VERSION);
        }

        #[test]
        fn tampered_candidate_and_sidecars_do_not_reach_pending_or_switch() {
            for case in ["main", "wal", "shm", "journal"] {
                let root = fixture();
                let (mut db, mut manager) = setup(root.path());
                let info = manager.backup(&mut db, root.path()).unwrap();
                let preview = manager
                    .prepare_restore(&mut db, &backup_dir(&info))
                    .unwrap();
                let workspace = work(&db);
                let target = if case == "main" {
                    "candidate.sqlite".to_owned()
                } else {
                    format!("candidate.sqlite-{case}")
                };
                fs::write(workspace.join(target), b"tampered").unwrap();
                assert_storage(manager.restore(&mut db, preview["token"].as_str().unwrap()));
                assert_eq!(read_note(&db), "备份值🙂");
                assert!(!marker(&db).exists());
            }
        }

        #[test]
        fn restore_refuses_to_switch_while_another_database_connection_is_open() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager.prepare_restore(&mut db, &backup_dir(&info)).unwrap();
            let other = Database::open(&db.file).unwrap();
            note(&other, "另一个进程刚写入的值");
            let error = manager.restore(&mut db, preview["token"].as_str().unwrap()).unwrap_err();
            assert_eq!(error.code, "STORAGE_ERROR");
            assert!(!marker(&db).exists());
            assert_eq!(read_note(&other), "另一个进程刚写入的值");
            assert_eq!(read_note(&db), "另一个进程刚写入的值");
            let foreign_keys: bool = db.connection().unwrap()
                .pragma_query_value(None, "foreign_keys", |row| row.get(0)).unwrap();
            assert!(foreign_keys, "恢复抢锁失败后重开的连接也必须启用外键约束");
            drop(other);
        }

        #[test]
        fn recovery_snapshot_must_succeed_before_pending_or_closing_live() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            let recovery = work(&db).join("recovery.sqlite");
            fs::write(&recovery, b"existing recovery evidence").unwrap();
            note(&db, "最新不能丢");
            assert_storage(manager.restore(&mut db, preview["token"].as_str().unwrap()));
            assert_eq!(fs::read(recovery).unwrap(), b"existing recovery evidence");
            assert_eq!(read_note(&db), "最新不能丢");
            assert!(!marker(&db).exists());
        }

        #[test]
        fn failure_after_pending_recovers_latest_value_and_reopens() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            // This obstruction is encountered only after pending is durable and live is closed.
            fs::write(work(&db).join("original"), b"do not overwrite").unwrap();
            note(&db, "切换前最新值");
            assert_storage(manager.restore(&mut db, preview["token"].as_str().unwrap()));
            assert_eq!(read_note(&db), "切换前最新值");
            assert!(!marker(&db).exists());
            db.close().unwrap();
            db = Database::open(&db.file).unwrap();
            assert_eq!(read_note(&db), "切换前最新值");
        }

        #[test]
        fn failure_after_switch_rolls_back_instead_of_initializing_empty_database() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            note(&db, "最新的恢复点");
            let result =
                manager.restore_inner(&mut db, preview["token"].as_str().unwrap(), |live| {
                    fs::write(live, b"injected partial database")?;
                    Err(AppError::storage("injected startup failure"))
                });
            assert_storage(result);
            assert_eq!(read_note(&db), "最新的恢复点");
            assert!(!marker(&db).exists());
        }

        #[test]
        fn rollback_failure_keeps_connection_closed_marker_and_evidence() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            let workspace = work(&db);
            let result =
                manager.restore_inner(&mut db, preview["token"].as_str().unwrap(), |live| {
                    fs::write(live, b"injected invalid new database")?;
                    fs::write(
                        workspace.join("recovery.sqlite"),
                        b"injected invalid recovery",
                    )?;
                    Err(AppError::storage("injected switch failure"))
                });
            assert_storage(result);
            assert!(db.conn.is_none());
            assert!(db.connection().is_err());
            assert!(marker(&db).exists());
            assert!(Database::open(&db.file).is_err());
            assert_eq!(
                fs::read(&db.file).unwrap(),
                b"injected invalid new database"
            );
            assert_eq!(
                fs::read(workspace.join("recovery.sqlite")).unwrap(),
                b"injected invalid recovery"
            );
        }

        #[test]
        fn same_live_source_and_invalid_input_are_rejected() {
            let root = fixture();
            let mut db = Database::open(&root.path().join("database.sqlite")).unwrap();
            note(&db, "原库");
            let mut manager = DataManager::new("test");
            assert_eq!(
                manager.backup(&mut db, Path::new("")).unwrap_err().code,
                "INVALID_INPUT"
            );
            assert_eq!(
                manager
                    .prepare_restore(&mut db, Path::new(""))
                    .unwrap_err()
                    .code,
                "INVALID_INPUT"
            );
            assert_eq!(
                manager.restore(&mut db, "../bad").unwrap_err().code,
                "INVALID_INPUT"
            );
            manifest_write(
                root.path(),
                &json!({"format":1,"schema_version":5,"app_version":"test","created_at":"2026-11-01T00:00:00Z","database_sha256":"0".repeat(64),"references":[]}),
            );
            assert!(manager.prepare_restore(&mut db, root.path()).is_err());
            assert!(!root.path().join("restore-work").exists());
            assert_eq!(read_note(&db), "原库");
        }

        #[test]
        fn hard_linked_live_source_is_not_an_independent_backup() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let dir = backup_dir(&info);
            let database = dir.join("database.sqlite");
            fs::remove_file(&database).unwrap();
            db.connection()
                .unwrap()
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
                .unwrap();
            fs::hard_link(&db.file, &database).unwrap();
            let mut manifest = info["manifest"].clone();
            // Compute directly: the product hash helper will itself reject hard links.
            manifest["database_sha256"] = json!(format!(
                "{:x}",
                Sha256::digest(fs::read(&database).unwrap())
            ));
            manifest_write(&dir, &manifest);
            assert_storage(manager.prepare_restore(&mut db, &dir));
            assert_eq!(read_note(&db), "备份值🙂");
            assert!(!db.file.parent().unwrap().join("restore-work").exists());
        }

        #[test]
        fn second_link_to_staged_candidate_invalidates_its_private_isolation() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            fs::hard_link(
                work(&db).join("candidate.sqlite"),
                root.path().join("exposed-candidate.sqlite"),
            )
            .unwrap();
            assert_storage(manager.restore(&mut db, preview["token"].as_str().unwrap()));
            assert!(!marker(&db).exists());
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn failed_new_selection_revokes_previous_preview() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let preview = manager
                .prepare_restore(&mut db, &backup_dir(&info))
                .unwrap();
            assert_storage(manager.prepare_restore(&mut db, &root.path().join("missing")));
            assert_eq!(
                manager
                    .restore(&mut db, preview["token"].as_str().unwrap())
                    .unwrap_err()
                    .code,
                "INVALID_INPUT"
            );
            assert_eq!(read_note(&db), "备份值🙂");
        }
        #[test]
        fn discarding_preview_keeps_the_backup_and_revokes_the_token() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            let directory = backup_dir(&info);
            let preview = manager.prepare_restore(&mut db, &directory).unwrap();
            let workspace = work(&db);
            manager.discard_restore_preview().unwrap();
            assert!(!workspace.exists());
            assert!(directory.join("database.sqlite").is_file());
            assert_eq!(
                manager.restore(&mut db, preview["token"].as_str().unwrap()).unwrap_err().code,
                "INVALID_INPUT"
            );
            assert_eq!(read_note(&db), "备份值🙂");
        }

        #[test]
        fn backup_and_preview_require_an_open_live_connection() {
            let root = fixture();
            let (mut db, mut manager) = setup(root.path());
            let info = manager.backup(&mut db, root.path()).unwrap();
            db.close().unwrap();
            assert_storage(manager.backup(&mut db, root.path()));
            assert_storage(manager.prepare_restore(&mut db, &backup_dir(&info)));
        }
    }
}
