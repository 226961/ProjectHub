use crate::database::{
    create_snapshot, inspect, recover_interrupted, validate_file, Database, SCHEMA_VERSION,
};
use crate::error::{AppError, AppResult};
use crate::paths::independent_file as regular_file;
use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

const MAX_MANIFEST_BYTES: u64 = 2 * 1024 * 1024;
const REPLACES: &str = "替换全部管理器项目、任务、交接、执行与设置；不是合并，不恢复项目源码。";
const REVISION_TABLES: &[&str] = &[
    "projects",
    "project_phases",
    "tasks",
    "requirements",
    "decisions",
    "project_memories",
    "memory_issues",
    "session_indexes",
    "key_paths",
];
const RESTORE_REVISION_KEY: &str = "restore_revision_watermark";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: u8,
    schema_version: i64,
    app_version: String,
    created_at: String,
    database_sha256: String,
    references: ManifestReferences,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum ManifestReferences {
    Listed(Vec<String>),
    Summary { count: usize },
}

struct Preview {
    token: String,
    live: PathBuf,
    workspace: PathBuf,
    staged_hash: String,
    operation: String,
}

/// The service must hold its database mutex for the entire call. Mutable borrows
/// serialize backup/restore with ordinary writes; a failed rollback leaves conn=None.
pub struct DataManager {
    app_version: String,
    preview: Option<Preview>,
}

impl DataManager {
    pub fn new(app_version: &str) -> Self {
        Self {
            app_version: app_version.to_owned(),
            preview: None,
        }
    }

    /// Create a complete backup in a new directory and remove partial output on failure.
    pub fn backup(&mut self, db: &mut Database, directory: &Path) -> AppResult<Value> {
        let parent = selected_directory(directory)?;
        let conn = db.connection()?;
        if self.app_version.is_empty() {
            return Err(AppError::invalid("应用版本不能为空"));
        }
        let schema = inspect(conn, false)?;
        let directory = parent.join(format!(
            "ProjectHub-{}-{}",
            Utc::now().format("%Y-%m-%dT%H-%M-%S-%3fZ"),
            Uuid::new_v4()
        ));
        fs::create_dir(&directory)?; // Exclusive: never merge with an existing backup.
        let result = (|| -> AppResult<Value> {
            let database = directory.join("database.sqlite");
            create_snapshot(conn, &database)?;
            // Read the references from the same snapshot, not a potentially newer live state.
            let snapshot = Connection::open_with_flags(&database, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let mut references = Vec::new();
            let mut seen = HashSet::new();
            let mut reference_queries = vec![
                "SELECT directory FROM projects WHERE directory IS NOT NULL ORDER BY rowid",
                "SELECT \"references\" FROM verifications WHERE length(\"references\")>0 ORDER BY rowid",
            ];
            if schema >= 6 {
                reference_queries.push("SELECT reference FROM session_indexes WHERE length(reference)>0 ORDER BY rowid");
                reference_queries.push("SELECT value FROM context_snapshots, json_each(context_snapshots.source_refs) ORDER BY context_snapshots.rowid, json_each.key");
            }
            if schema >= 7 {
                reference_queries.push("SELECT relative_path FROM verification_file_fingerprints ORDER BY rowid");
            }
            if schema >= 8 {
                reference_queries.push("SELECT path FROM key_paths ORDER BY rowid");
            }
            if schema >= 9 {
                reference_queries.push("SELECT json_extract(decision_json,'$.references') FROM closeout_records WHERE length(json_extract(decision_json,'$.references'))>0 ORDER BY rowid");
            }
            for sql in reference_queries {
                let mut query = snapshot.prepare(sql)?;
                for value in query.query_map([], |row| row.get::<_, String>(0))? {
                    let value = value?;
                    if seen.insert(value.clone()) { references.push(value); }
                }
            }
            snapshot.close().map_err(|(_, error)| error)?;
            let count = references.len();
            let mut manifest = Manifest {
                format: 1,
                schema_version: schema,
                app_version: self.app_version.clone(),
                created_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
                database_sha256: sha256(&database)?,
                references: ManifestReferences::Listed(references),
            };
            let mut bytes = serde_json::to_vec_pretty(&manifest).map_err(storage_json)?;
            if bytes.len() as u64 > MAX_MANIFEST_BYTES {
                // Large manifests retain the count. The snapshot holds the full references.
                manifest.format = 2;
                manifest.references = ManifestReferences::Summary { count };
                bytes = serde_json::to_vec_pretty(&manifest).map_err(storage_json)?;
            }
            write_new(&directory.join("manifest.json"), &bytes)?;
            Ok(json!({"directory": directory, "manifest": manifest}))
        })();
        match result {
            Ok(value) => Ok(value),
            Err(error) => Err(operation_failure(&directory, error, "备份目录")),
        }
    }

    /// Revoke the active preview token and remove its private copy before a new selection.
    pub fn discard_restore_preview(&mut self) -> AppResult<()> {
        if let Some(previous) = self.preview.take() {
            let base = previous.workspace.parent().expect("preview workspace has a parent");
            if path_exists(base)? {
                ensure_existing_directory(base)?;
                remove_operation_directory(&previous.workspace)?;
            }
        }
        Ok(())
    }

    /// Validate and stage a private copy of the selected backup for later confirmation.
    pub fn prepare_restore(&mut self, db: &mut Database, directory: &Path) -> AppResult<Value> {
        self.discard_restore_preview()?;
        db.connection()?;
        let directory = selected_directory(directory)?;
        let live = live_path(db)?;
        let database = directory.join("database.sqlite");
        regular_file(&database)?;
        if fs::canonicalize(&database)? == live {
            return Err(AppError::invalid(
                "备份源不能是当前数据库，必须使用独立备份目录",
            ));
        }
        no_sidecars(&database)?;
        let manifest = read_manifest(&directory.join("manifest.json"))?;
        let parent = live
            .parent()
            .ok_or_else(|| AppError::storage("数据库路径没有父目录"))?;
        let base = parent.join("restore-work");
        ensure_private_directory(&base)?;
        let operation = Uuid::new_v4().to_string();
        let workspace = base.join(&operation);
        fs::create_dir(&workspace)?;
        let result = (|| -> AppResult<String> {
            let staged = workspace.join("candidate.sqlite");
            copy_new(&database, &staged)?;
            if sha256(&staged)? != manifest.database_sha256 {
                return Err(AppError::storage("备份校验和不匹配，当前数据未改变"));
            }
            if validate_file(&staged)? != manifest.schema_version {
                return Err(AppError::storage("清单结构版本与数据库不一致"));
            }
            // This workspace has no live restore-state marker. Only the private copy is
            // migrated, including a pre-upgrade snapshot provided by Database::open.
            let mut migrated = Database::open(&staged)?;
            migrated
                .connection()?
                .pragma_update(None, "journal_mode", "DELETE")?;
            migrated.close()?;
            fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&staged)?
                .sync_all()?;
            no_sidecars(&staged)?;
            if validate_file(&staged)? != SCHEMA_VERSION {
                return Err(AppError::storage("恢复副本未升级到当前结构版本"));
            }
            sha256(&staged)
        })();
        let staged_hash = match result {
            Ok(hash) => hash,
            Err(error) => return Err(operation_failure(&workspace, error, "恢复预览目录")),
        };
        let token = Uuid::new_v4().to_string();
        self.preview = Some(Preview {
            token: token.clone(),
            live,
            workspace,
            staged_hash,
            operation,
        });
        Ok(
            json!({"token": token, "directory": directory, "manifest": manifest, "replaces": REPLACES}),
        )
    }

    pub fn restore(&mut self, db: &mut Database, token: &str) -> AppResult<Value> {
        self.restore_inner(db, token, |_| Ok(()))
    }

    // The callback is a narrow fault-injection seam used by the integration tests;
    // production always uses the no-op closure above.
    fn restore_inner<F>(
        &mut self,
        db: &mut Database,
        token: &str,
        after_switch: F,
    ) -> AppResult<Value>
    where
        F: FnOnce(&Path) -> AppResult<()>,
    {
        db.connection()?;
        if Uuid::parse_str(token).is_err() {
            return Err(AppError::invalid("恢复令牌无效，请重新选择备份"));
        }
        let preview = self
            .preview
            .as_ref()
            .filter(|preview| preview.token == token)
            .ok_or_else(|| AppError::invalid("恢复预览已失效，请重新选择备份"))?;
        if live_path(db)? != preview.live {
            return Err(AppError::invalid(
                "恢复预览属于另一个数据库，请重新选择备份",
            ));
        }
        // Consume once an execution is attempted, even when validation/snapshot fails.
        let preview = self.preview.take().expect("checked above");
        let parent = preview
            .live
            .parent()
            .ok_or_else(|| AppError::storage("数据库路径无效"))?;
        let marker = parent.join("restore-state.json");
        if path_exists(&marker)? {
            return Err(AppError::storage("存在未完成的恢复标记，请先重启完成恢复"));
        }
        ensure_existing_directory(&parent.join("restore-work"))?;
        ensure_existing_directory(&preview.workspace)?;
        let candidate = preview.workspace.join("candidate.sqlite");
        verify_candidate(&candidate, &preview.staged_hash)?;
        let recovery = preview.workspace.join("recovery.sqlite");
        // 先拒绝已有恢复点，随后独占数据库；独占锁内再取最新快照，避免抢锁期间其他进程写入被漏掉。
        if path_exists(&recovery)? {
            return Err(AppError::storage("恢复点已存在，禁止覆盖"));
        }
        verify_candidate(&candidate, &preview.staged_hash)?;
        let lock = db.begin_exclusive_maintenance()?;
        let switched = (|| -> AppResult<Value> {
            let source = Connection::open_with_flags(&preview.live, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            create_snapshot(&source, &recovery)?;
            let live_revision = highest_revision(&source)?;
            source.close().map_err(|(_, error)| error)?;
            verify_candidate(&candidate, &preview.staged_hash)?;
            write_marker(parent, &preview.operation, "pending")?;
            quarantine(&preview.live, &preview.workspace.join("original"))?;
            copy_new(&candidate, &preview.live)?;
            after_switch(&preview.live)?;
            verify_candidate(&preview.live, &preview.staged_hash)?;
            // Do NOT use Database::open while pending: it would correctly roll back
            // our new live file. No CREATE flag, no migration, no empty fallback.
            let mut conn =
                Connection::open_with_flags(&preview.live, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
            conn.busy_timeout(Duration::from_secs(5))?;
            conn.pragma_update(None, "foreign_keys", true)?;
            rebase_restored_revisions(&mut conn, live_revision)?;
            conn.pragma_update(None, "journal_mode", "WAL")?;
            inspect(&conn, false)?;
            db.conn = Some(conn);
            write_marker(parent, &preview.operation, "committed")?;
            // A durable committed marker is safe to leave for next startup if cleanup
            // fails. Reporting a failed restore here would misrepresent committed data.
            let _ = fs::remove_file(&marker);
            Ok(json!({"recovery_directory": preview.workspace}))
        })();
        match switched {
            Ok(value) => {
                db.complete_exclusive_maintenance(lock)?;
                Ok(value)
            }
            Err(original) => {
                if let Err(close_error) = db.close() {
                    // Drop the remaining handle and fail closed, never hand an old or
                    // partially switched connection back to ordinary writes.
                    db.conn.take();
                    return Err(AppError::storage(format!(
                        "{original}；关闭失败：{close_error}；保留恢复目录后重启"
                    )));
                }
                let rollback = (|| -> AppResult<()> {
                    if path_exists(&marker)? {
                        recover_interrupted(&preview.live)
                            .map_err(|e| AppError::storage(e.to_string()))?;
                    }
                    // If evidence is missing, reject before Database::open can create.
                    regular_file(&preview.live)?;
                    validate_file(&preview.live)?;
                    *db = Database::open_after_locked_recovery(&db.file, lock)?;
                    Ok(())
                })();
                match rollback {
                    Ok(()) => Err(original),
                    Err(error) => Err(AppError::storage(format!(
                        "{original}；自动恢复失败：{error}；已停止数据库读写，请保留 {}",
                        preview.workspace.display()
                    ))),
                }
            }
        }
    }
}

/// Read the highest revision issued by this database, including across empty restores.
fn highest_revision(conn: &Connection) -> AppResult<i64> {
    let mut highest: i64 = conn.query_row(
        "SELECT coalesce((SELECT CAST(value AS INTEGER) FROM app_settings WHERE key=?1), 0)",
        [RESTORE_REVISION_KEY],
        |row| row.get(0),
    )?;
    for table in REVISION_TABLES {
        let revision: i64 = conn.query_row(
            &format!("SELECT coalesce(max(revision), 0) FROM {table}"),
            [],
            |row| row.get(0),
        )?;
        highest = highest.max(revision);
    }
    Ok(highest)
}

/// Give restored rows a fresh concurrency token while preserving immutable history.
fn rebase_restored_revisions(conn: &mut Connection, live_revision: i64) -> AppResult<()> {
    // Revisions travel through JavaScript numbers and must remain exact.
    const MAX_SAFE_REVISION: i64 = (1 << 53) - 1;
    let highest = highest_revision(conn)?.max(live_revision);
    if highest >= MAX_SAFE_REVISION - 1 {
        return Err(AppError::storage("数据库修订号超出可恢复范围"));
    }
    let revision = highest + 1;
    let tx = conn.transaction()?;
    for table in REVISION_TABLES {
        tx.execute(&format!("UPDATE {table} SET revision=?1"), [revision])?;
    }
    tx.execute(
        "INSERT INTO app_settings(key,value,updated_at) VALUES (?1,?2,?3)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
        params![RESTORE_REVISION_KEY, revision.to_string(), Utc::now().to_rfc3339()],
    )?;
    tx.commit()?;
    Ok(())
}

fn storage_json(error: serde_json::Error) -> AppError {
    AppError::storage(format!("备份清单格式无效：{error}"))
}

fn selected_directory(path: &Path) -> AppResult<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(AppError::invalid("请选择目录"));
    }
    let path = fs::canonicalize(path)?;
    if !path.is_dir() {
        return Err(AppError::storage("所选路径不是目录"));
    }
    Ok(path)
}

fn live_path(db: &Database) -> AppResult<PathBuf> {
    regular_file(&db.file)?;
    Ok(fs::canonicalize(&db.file)?)
}

fn path_exists(path: &Path) -> AppResult<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// Remove a private operation directory, treating an already missing directory as cleaned.
fn remove_operation_directory(path: &Path) -> AppResult<()> {
    match fs::remove_dir_all(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

/// Preserve the original operation failure while exposing a cleanup failure and its path.
fn operation_failure(path: &Path, original: AppError, label: &str) -> AppError {
    match remove_operation_directory(path) {
        Ok(()) => original,
        Err(cleanup) => AppError::storage(format!(
            "{original}；{label}清理失败，仍保留 {}：{cleanup}",
            path.display()
        )),
    }
}

fn ensure_existing_directory(path: &Path) -> AppResult<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(AppError::storage("恢复工作目录必须是独立的普通目录"));
    }
    Ok(())
}

fn ensure_private_directory(path: &Path) -> AppResult<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            ensure_existing_directory(path)
        }
        Err(error) => Err(error.into()),
    }
}

fn no_sidecars(path: &Path) -> AppResult<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        if path_exists(Path::new(&name))? {
            return Err(AppError::storage(
                "备份或恢复副本存在未隔离的 SQLite 日志文件，请重新备份或预览",
            ));
        }
    }
    Ok(())
}

fn sha256(path: &Path) -> AppResult<String> {
    regular_file(path)?;
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn read_manifest(path: &Path) -> AppResult<Manifest> {
    regular_file(path)?;
    let mut file = fs::File::open(path)?;
    if file.metadata()?.len() > MAX_MANIFEST_BYTES {
        return Err(AppError::storage("备份清单过大"));
    }
    let mut bytes = Vec::new();
    (&mut file)
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(AppError::storage("备份清单过大"));
    }
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(storage_json)?;
    if !matches!(
        (manifest.format, &manifest.references),
        (1, ManifestReferences::Listed(_)) | (2, ManifestReferences::Summary { .. })
    ) || !(1..=SCHEMA_VERSION).contains(&manifest.schema_version)
        || manifest.app_version.is_empty()
        || !manifest.created_at.ends_with('Z')
        || DateTime::parse_from_rfc3339(&manifest.created_at).is_err()
        || manifest.database_sha256.len() != 64
        || !manifest
            .database_sha256
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return Err(AppError::storage("备份清单版本、日期或校验和格式无效"));
    }
    Ok(manifest)
}

fn copy_new(source: &Path, target: &Path) -> AppResult<()> {
    regular_file(source)?;
    let mut source = fs::File::open(source)?;
    let mut target = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(target)?;
    std::io::copy(&mut source, &mut target)?;
    target.sync_all()?;
    Ok(())
}

fn write_new(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

fn verify_candidate(candidate: &Path, expected: &str) -> AppResult<()> {
    no_sidecars(candidate)?;
    if sha256(candidate)? != expected {
        return Err(AppError::storage("预览副本已变化，请重新选择备份"));
    }
    if validate_file(candidate)? != SCHEMA_VERSION {
        return Err(AppError::storage("恢复副本结构版本无效"));
    }
    Ok(())
}

fn write_marker(parent: &Path, operation: &str, phase: &str) -> AppResult<()> {
    let marker = parent.join("restore-state.json");
    let expected = json!({"version": 1, "operation": operation, "phase": "pending"});
    if phase == "pending" {
        if path_exists(&marker)? {
            return Err(AppError::storage("已有恢复标记，禁止覆盖"));
        }
    } else {
        regular_file(&marker)?;
        let current: Value = serde_json::from_slice(&fs::read(&marker)?).map_err(storage_json)?;
        if current != expected {
            return Err(AppError::storage("恢复标记已变化，禁止提交"));
        }
    }
    let temp = parent.join(format!(".restore-state-{}.tmp", Uuid::new_v4()));
    write_new(
        &temp,
        &serde_json::to_vec(&json!({"version":1,"operation":operation,"phase":phase}))
            .map_err(storage_json)?,
    )?;
    fs::rename(&temp, &marker)?;
    #[cfg(unix)]
    fs::File::open(parent)?.sync_all()?;
    Ok(())
}

fn quarantine(live: &Path, destination: &Path) -> AppResult<()> {
    fs::create_dir(destination)?;
    let name = live
        .file_name()
        .ok_or_else(|| AppError::storage("数据库文件名无效"))?;
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut source = live.as_os_str().to_os_string();
        source.push(suffix);
        let source = Path::new(&source);
        if path_exists(source)? {
            let mut target = name.to_os_string();
            target.push(suffix);
            fs::rename(source, destination.join(target))?;
        }
    }
    Ok(())
}
