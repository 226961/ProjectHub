use crate::error::{AppError, AppResult};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags, TransactionBehavior,
};
use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub const APPLICATION_ID: i64 = 0x50485542;
pub const SCHEMA_VERSION: i64 = 10;
pub const MIGRATIONS: [&str; SCHEMA_VERSION as usize] = [
    include_str!("../migrations/001.sql"),
    include_str!("../migrations/002.sql"),
    include_str!("../migrations/003.sql"),
    include_str!("../migrations/004.sql"),
    include_str!("../migrations/005.sql"),
    include_str!("../migrations/006.sql"),
    include_str!("../migrations/007.sql"),
    include_str!("../migrations/008.sql"),
    include_str!("../migrations/009.sql"),
    include_str!("../migrations/010.sql"),
];
pub struct Database {
    pub conn: Option<Connection>,
    pub file: PathBuf,
}

pub fn inspect(conn: &Connection, allow_empty: bool) -> AppResult<i64> {
    let check: String = conn.pragma_query_value(None, "quick_check", |r| r.get(0))?;
    if check != "ok" {
        return Err(AppError::storage("数据库完整性检查失败"));
    }
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let app_id: i64 = conn.pragma_query_value(None, "application_id", |r| r.get(0))?;
    let count: i64 = conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",
        [],
        |r| r.get(0),
    )?;
    if allow_empty && count == 0 && version == 0 && app_id == 0 {
        return Ok(0);
    }
    if app_id != APPLICATION_ID {
        return Err(AppError::storage("不是 Project Hub 数据库；不会重新初始化"));
    }
    if !(1..=SCHEMA_VERSION).contains(&version) {
        return Err(AppError::storage(format!("不支持的数据库版本：{version}")));
    }
    conn.prepare("SELECT key,value,updated_at FROM app_settings LIMIT 0")?;
    if version >= 2 {
        for sql in [
            "SELECT id,revision,current_phase_id,focus_task_id FROM projects LIMIT 0",
            "SELECT id,project_id FROM project_phases LIMIT 0",
            "SELECT id,project_id,phase_id,status FROM tasks LIMIT 0",
            "SELECT id,request_id FROM activity_logs LIMIT 0",
            "SELECT request_id,payload,result FROM mutation_requests LIMIT 0",
        ] {
            conn.prepare(sql)?;
        }
        if conn
            .prepare("PRAGMA foreign_key_check")?
            .query([])?
            .next()?
            .is_some()
        {
            return Err(AppError::storage("数据库关联完整性检查失败"));
        }
    }
    if version >= 3 {
        conn.prepare(
            "SELECT id,project_id,status,converted_task_id,revision FROM requirements LIMIT 0",
        )?;
    }
    if version >= 4 {
        conn.prepare("SELECT work_epoch,current_execution_id FROM tasks LIMIT 0")?;
        for table in [
            "handoff_snapshots",
            "executions",
            "verifications",
            "verification_resolutions",
            "acceptances",
        ] {
            conn.prepare(&format!("SELECT * FROM {table} LIMIT 0"))?;
        }
    }
    if version >= 5 {
        conn.prepare("SELECT id,project_id,task_id,title,conclusion,rationale,alternatives,impact,revision,created_at,updated_at FROM decisions LIMIT 0")?;
        conn.prepare("SELECT decision_id,project_id,task_id,title,conclusion,rationale,alternatives,impact,revision,created_at FROM decision_revisions LIMIT 0")?;
    }
    if version >= 6 {
        for sql in [
            "SELECT project_id,constraints,key_directories,run_entry,data_location,next_step,revision,created_at,updated_at FROM project_memories LIMIT 0",
            "SELECT project_id,constraints,key_directories,run_entry,data_location,next_step,revision,created_at,updated_at FROM project_memory_revisions LIMIT 0",
            "SELECT id,project_id,title,details,resolved,revision,created_at,updated_at FROM memory_issues LIMIT 0",
            "SELECT id,project_id,title,agent,summary,reference,task_id,snapshot_id,revision,created_at,updated_at FROM session_indexes LIMIT 0",
            "SELECT id,project_id,body,generated_at,source_refs,source_revision,created_at FROM context_snapshots LIMIT 0",
        ] { conn.prepare(sql)?; }
    }
    if version >= 7 {
        for sql in [
            "SELECT id,project_id,task_id,work_epoch,capture_kind,execution_id,verification_id,baseline_snapshot_id,directory,repository_kind,branch,commit_hash,dirty,checked_at,files_json,summary_json,message,created_at FROM git_evidence_snapshots LIMIT 0",
            "SELECT id,project_id,task_id,verification_id,observation_token,observation_json,decision,note,created_at,request_id FROM git_evidence_reviews LIMIT 0",
            "SELECT id,project_id,task_id,execution_id,verification_id,root_directory,relative_path,status,sha256,size_bytes,modified_at,checked_at,request_id FROM verification_file_fingerprints LIMIT 0",
            "SELECT id,project_id,task_id,execution_id,commit_hash,note,linked_at,request_id FROM execution_commits LIMIT 0",
            "SELECT id,project_id,task_id,execution_id,verification_id,related_verification_id,relation_kind,note,created_at,request_id FROM verification_relations LIMIT 0",
        ] { conn.prepare(sql)?; }
    }
    if version >= 8 {
        conn.prepare("SELECT id,project_id,label,path,revision,created_at,updated_at FROM key_paths LIMIT 0")?;
        let invalid: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM requirements WHERE status NOT IN ('NEW','DEFERRED','REJECTED','CONVERTED','HANDLED'))", [], |r| r.get(0))?;
        if invalid { return Err(AppError::storage("需求状态数据不完整")); }
    }
    if version >= 9 {
        conn.prepare("SELECT id,project_id,phase_id,previous_id,source_revision,outcome,source_json,decision_json,body,request_id,created_at FROM closeout_records LIMIT 0")?;
        let invalid: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM closeout_records r JOIN closeout_records p ON p.id=r.previous_id WHERE r.project_id<>p.project_id OR r.phase_id IS NOT p.phase_id OR p.rowid>=r.rowid)", [], |r| r.get(0))?;
        if invalid { return Err(AppError::storage("结项摘要的前次记录关联不完整")); }
    }
    if version >= 10 {
        conn.prepare("SELECT id,project_id,content_hash,plan_json,result_json,request_id,created_at FROM plan_imports LIMIT 0")?;
        let invalid: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM plan_imports i JOIN mutation_requests m ON m.request_id=i.request_id WHERE m.operation<>'plan.import' OR json_extract(m.payload,'$.project_id')<>i.project_id OR json_extract(m.result,'$.id')<>i.id)", [], |r| r.get(0))?;
        if invalid { return Err(AppError::storage("计划导入回执关联不完整")); }
        if conn.prepare("PRAGMA foreign_key_check")?.query([])?.next()?.is_some() { return Err(AppError::storage("计划导入数据关联完整性检查失败")); }
    }
    Ok(version)
}
pub fn validate_file(file: &Path) -> AppResult<i64> {
    let conn = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let version = inspect(&conn, false)?;
    let check: String = conn.pragma_query_value(None, "integrity_check", |r| r.get(0))?;
    if check != "ok" {
        return Err(AppError::storage("数据库完整性检查失败"));
    }
    Ok(version)
}
pub fn create_snapshot(source: &Connection, target: &Path) -> AppResult<()> {
    // Reserve exclusively; a failed snapshot must never overwrite a user-selected file.
    drop(
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(target)?,
    );
    let mut destination = Connection::open_with_flags(target, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    {
        let backup = Backup::new(source, &mut destination)?;
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            match backup.step(128)? {
                StepResult::Done => break,
                StepResult::More => {}
                StepResult::Busy | StepResult::Locked => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => return Err(AppError::storage("备份状态异常")),
            }
            if Instant::now() > deadline {
                return Err(AppError::storage("一致性备份超时，原数据未改变"));
            }
        }
    }
    destination.pragma_update(None, "journal_mode", "DELETE")?;
    inspect(&destination, false)?;
    destination.close().map_err(|(_, e)| e)?;
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(target)?
        .sync_all()?;
    validate_file(target)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Marker {
    version: u8,
    phase: String,
    operation: String,
}
pub fn recover_interrupted(file: &Path) -> AppResult<()> {
    let parent = file
        .parent()
        .ok_or_else(|| AppError::storage("数据库路径没有父目录"))?;
    let marker = parent.join("restore-state.json");
    if !marker.exists() {
        return Ok(());
    }
    let state: Marker = serde_json::from_str(&fs::read_to_string(&marker)?)?;
    if state.version != 1
        || !["pending", "committed"].contains(&state.phase.as_str())
        || Uuid::parse_str(&state.operation).is_err()
    {
        return Err(AppError::storage(
            "恢复标记无效，请保留恢复目录，禁止初始化空库",
        ));
    }
    if state.phase == "committed" && validate_file(file).is_ok() {
        fs::remove_file(marker)?;
        return Ok(());
    }
    let operation = parent.join("restore-work").join(state.operation);
    let recovery = operation.join("recovery.sqlite");
    validate_file(&recovery)?;
    let quarantine = operation.join(format!("interrupted-{}", Uuid::new_v4()));
    fs::create_dir_all(&quarantine)?;
    let name = file
        .file_name()
        .ok_or_else(|| AppError::storage("数据库文件名无效"))?
        .to_string_lossy();
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let source = parent.join(format!("{name}{suffix}"));
        if source.exists() {
            fs::rename(&source, quarantine.join(format!("{name}{suffix}")))?;
        }
    }
    let mut source = fs::File::open(&recovery)?;
    let mut target = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(file)?;
    std::io::copy(&mut source, &mut target)?;
    target.sync_all()?;
    drop(target);
    validate_file(file)?;
    fs::remove_file(marker)?;
    Ok(())
}
impl Database {
    pub fn connection(&self) -> AppResult<&Connection> {
        self.conn
            .as_ref()
            .ok_or_else(|| AppError::storage("数据库已关闭或恢复失败；请保留恢复目录后重启"))
    }
    pub fn connection_mut(&mut self) -> AppResult<&mut Connection> {
        self.conn
            .as_mut()
            .ok_or_else(|| AppError::storage("数据库已关闭或恢复失败；请保留恢复目录后重启"))
    }
    pub fn close(&mut self) -> AppResult<()> {
        if let Some(conn) = self.conn.take() {
            if let Err((conn, error)) = conn.close() {
                self.conn = Some(conn);
                return Err(error.into());
            }
        }
        Ok(())
    }

    pub fn open(file: &Path) -> AppResult<Self> {
        let parent = file
            .parent()
            .ok_or_else(|| AppError::storage("数据库路径无效"))?;
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut name = file.as_os_str().to_os_string();
            name.push(suffix);
            let path = PathBuf::from(name);
            match fs::symlink_metadata(&path) {
                Ok(_) => crate::paths::independent_file(&path)?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e.into()),
            }
        }
        recover_interrupted(file)?;
        let existing = file.exists();
        if existing {
            let source = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let version = inspect(&source, false)?;
            if version < SCHEMA_VERSION {
                let dir = parent.join("pre-upgrade");
                fs::create_dir_all(&dir)?;
                create_snapshot(
                    &source,
                    &dir.join(format!("v{version}-{}.sqlite", Uuid::new_v4())),
                )?;
            }
        }
        fs::create_dir_all(parent)?;
        let mut conn = Connection::open(file)?;
        let version = inspect(&conn, !existing)?;
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.busy_timeout(Duration::from_secs(5))?;
        {
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            for (index, sql) in MIGRATIONS.iter().enumerate() {
                let next = index as i64 + 1;
                if next > version {
                    tx.execute_batch(sql)?;
                    tx.pragma_update(None, "user_version", next)?;
                }
            }
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
            tx.commit()?;
        }
        inspect(&conn, false)?;
        Ok(Self {
            conn: Some(conn),
            file: file.to_path_buf(),
        })
    }
    pub fn snapshot(&self, target: &Path) -> AppResult<()> {
        create_snapshot(self.connection()?, target)
    }
}
