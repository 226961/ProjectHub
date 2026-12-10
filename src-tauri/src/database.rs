use crate::error::{AppError, AppResult};
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags, TransactionBehavior,
};
use serde::Deserialize;
use std::{
    fs::{self, TryLockError},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub const APPLICATION_ID: i64 = 0x50485542;
pub const SCHEMA_VERSION: i64 = 12;
const DEFAULT_LOCK_TIMEOUT: Duration = Duration::from_millis(1500);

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
    include_str!("../migrations/011.sql"),
    include_str!("../migrations/012.sql"),
];

/// 跨进程数据库锁模式：普通读写共享 `Shared`，初始化/升级/崩溃恢复/整库替换独占 `Exclusive`。
#[derive(Copy, Clone, Eq, PartialEq, Debug)]
pub enum LockMode {
    Shared,
    Exclusive,
}

/// 数据库旁的操作系统文件锁守卫；不删除锁文件，避免不同进程锁住不同文件实体。
pub struct DbLock {
    file: fs::File,
    mode: LockMode,
    admission: Option<fs::File>,
}

impl DbLock {
    /// 在仍持有入口锁时将独占锁降为共享锁，防止解锁与重锁间插入另一个恢复进程。
    fn into_shared(mut self) -> AppResult<Self> {
        if self.mode == LockMode::Exclusive {
            self.file.unlock()?;
            self.file.try_lock_shared().map_err(|error| {
                AppError::storage(format!("数据库维护锁降级失败：{error}"))
            })?;
            self.mode = LockMode::Shared;
            self.admission.take();
        }
        Ok(self)
    }
}

impl Drop for DbLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

/// 返回与数据库同目录的锁路径；由操作系统解析目录别名，替换数据库时锁文件保持原位。
fn lock_file_path(db_file: &Path) -> AppResult<PathBuf> {
    let mut name = db_file.file_name().ok_or_else(|| AppError::storage("数据库文件名无效"))?.to_os_string();
    name.push(".lock");
    Ok(db_file.with_file_name(name))
}

/// 打开持久锁文件；拒绝符号链接和硬链接，不截断已有文件。
fn open_lock_file(path: &Path) -> AppResult<fs::File> {
    if path.exists() {
        crate::paths::independent_file(path)?;
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    crate::paths::independent_file(path)?;
    Ok(file)
}

/// 等待一个 OS 文件锁直到统一截止时刻；忙和 I/O 失败分别返回明确错误。
fn wait_lock(file: &fs::File, mode: LockMode, deadline: Instant) -> AppResult<()> {
    loop {
        let attempt = match mode {
            LockMode::Shared => file.try_lock_shared(),
            LockMode::Exclusive => file.try_lock(),
        };
        match attempt {
            Ok(()) => return Ok(()),
            Err(TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return Err(AppError::storage(
                        "数据库正在被其他 Project Hub 进程使用（桌面端、CLI 或 MCP），请稍后重试",
                    ));
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
    }
}

/// 获取数据库共享/独占锁；入口锁防止独占降级期间被抢占，进程退出自动释放两把 OS 锁。
pub fn acquire_db_lock(db_file: &Path, mode: LockMode, timeout: Duration) -> AppResult<DbLock> {
    let lock_path = lock_file_path(db_file)?;
    fs::create_dir_all(lock_path.parent().ok_or_else(|| AppError::storage("锁路径无效"))?)?;
    let deadline = Instant::now() + timeout;
    let admission = open_lock_file(&lock_path.with_extension("lock.gate"))?;
    wait_lock(&admission, LockMode::Exclusive, deadline)?;
    let file = open_lock_file(&lock_path)?;
    wait_lock(&file, mode, deadline)?;
    Ok(DbLock {
        file,
        mode,
        admission: if mode == LockMode::Exclusive { Some(admission) } else { None },
    })
}

pub struct Database {
    pub conn: Option<Connection>,
    pub file: PathBuf,
    lock: Option<DbLock>,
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
    if version >= 11 {
        conn.prepare("SELECT doc_id,project_id,source_type,source_id,title,content,content_hash,embedding_model,embedding_json,updated_at FROM search_documents LIMIT 0")?;
        conn.prepare("SELECT rowid,title,content FROM search_documents_fts LIMIT 0")?;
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

/// 发布守卫：独占锁必须覆盖检查、快照和后续入口切换的完整时间。
pub struct ReleaseDatabaseGuard {
    _lock: DbLock,
    pub snapshot_version: i64,
}

impl ReleaseDatabaseGuard {
    /// 对已有数据库取得独占锁并创建一致性快照；拒绝缺库、恢复标记或非法侧车，不迁移源库。
    /// 参数为数据库路径和全新快照目标；失败保留所有文件和可能的不完整快照。
    pub fn acquire(file: &Path, target: &Path, timeout: Duration) -> AppResult<Self> {
        let parent = file.parent().ok_or_else(|| AppError::storage("数据库路径无效"))?;
        if !parent.is_dir() {
            return Err(AppError::storage("正式数据目录不存在，拒绝发布"));
        }
        let lock = acquire_db_lock(file, LockMode::Exclusive, timeout)?;
        match fs::symlink_metadata(parent.join("restore-state.json")) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error.into()),
            Ok(_) => return Err(AppError::storage("数据库有未处理的恢复标记，拒绝发布")),
        }
        validate_sqlite_family(file)?;
        if !file.is_file() {
            return Err(AppError::storage("正式数据库不存在，拒绝发布并保留可能的恢复现场"));
        }
        let source = connect_existing(file, false)?;
        let version = inspect(&source, false)?;
        create_snapshot(&source, target)?;
        source.close().map_err(|(_, error)| error)?;
        Ok(Self { _lock: lock, snapshot_version: version })
    }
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
fn sqlite_sidecar(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

/// Detect a rollback journal so SQLite can inspect it under the maintenance lock.
fn rollback_journal_exists(file: &Path) -> AppResult<bool> {
    match fs::symlink_metadata(sqlite_sidecar(file, "-journal")) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// 校验当前 SQLite 主库及侧车文件的普通文件身份；必须在跨进程锁内执行。
fn validate_sqlite_family(file: &Path) -> AppResult<()> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let path = sqlite_sidecar(file, suffix);
        match fs::symlink_metadata(&path) {
            Ok(_) => crate::paths::independent_file(&path)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

/// 删除临时初始化库及其可能产生的 SQLite 侧车文件，防止首次建库失败遗留脏文件。
fn cleanup_sqlite_family(base: &Path) {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut name = base.as_os_str().to_os_string();
        name.push(suffix);
        let _ = fs::remove_file(PathBuf::from(name));
    }
}

/// 在同目录临时文件完成全新数据库建库与全量迁移，校验通过后原子重命名为正式库。
fn initialize_new_file(file: &Path) -> AppResult<()> {
    let parent = file
        .parent()
        .ok_or_else(|| AppError::storage("数据库路径无效"))?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = file.as_os_str().to_os_string();
        sidecar.push(suffix);
        match fs::symlink_metadata(Path::new(&sidecar)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error.into()),
            Ok(_) => return Err(AppError::storage("数据库主文件缺失但仍存在 SQLite 侧车文件；请保留原目录，禁止初始化空库")),
        }
    }
    let temp = parent.join(format!(".init-{}.sqlite", Uuid::new_v4()));
    drop(fs::OpenOptions::new().write(true).create_new(true).open(&temp)?);
    let init_result = (|| -> AppResult<()> {
        let mut conn = connect_existing(&temp, true)?;
        migrate(&mut conn, 0)?;
        conn.close().map_err(|(_, error)| error)?;
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&temp)?
            .sync_all()?;
        validate_file(&temp)?;
        fs::rename(&temp, file)?;
        Ok(())
    })();
    if init_result.is_err() {
        cleanup_sqlite_family(&temp);
    }
    init_result
}

/// 在同一事务内应用迁移和检查新结构；任何 SQL 或检查失败都不提交。
fn migrate(conn: &mut Connection, version: i64) -> AppResult<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index as i64 + 1)?;
    }
    tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    inspect(&tx, false)?;
    tx.commit()?;
    Ok(())
}

/// Inspect and upgrade under the exclusive lock, taking a snapshot before migration.
fn upgrade(file: &Path, parent: &Path) -> AppResult<()> {
    // SQLite rolls back a hot journal on the first read of a writable connection.
    let source = connect_existing(file, rollback_journal_exists(file)?)?;
    let version = inspect(&source, false)?;
    if version == SCHEMA_VERSION {
        return Ok(());
    }
    let dir = parent.join("pre-upgrade");
    fs::create_dir_all(&dir)?;
    let snapshot_path = dir.join(format!("v{version}-{}.sqlite", Uuid::new_v4()));
    create_snapshot(&source, &snapshot_path)?;
    drop(source);
    let mut conn = connect_existing(file, true)?;
    migrate(&mut conn, version).map_err(|error| {
        AppError::storage(format!("数据库升级失败，升级前快照保留在 {}：{error}", snapshot_path.display()))
    })
}

/// 打开已存在的 SQLite 文件，配置忙等待与外键约束；不创建库、不切换日志模式。
fn connect_existing(file: &Path, writable: bool) -> AppResult<Connection> {
    let flags = if writable { OpenFlags::SQLITE_OPEN_READ_WRITE } else { OpenFlags::SQLITE_OPEN_READ_ONLY };
    let conn = Connection::open_with_flags(file, flags)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "foreign_keys", true)?;
    Ok(conn)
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
        self.lock = None;
        Ok(())
    }

    /// 先占入口锁，再关闭共享连接并升级独占；等待期间阻止新的数据库连接插队。
    pub fn begin_exclusive_maintenance(&mut self) -> AppResult<DbLock> {
        let lock_path = lock_file_path(&self.file)?;
        let gate = open_lock_file(&lock_path.with_extension("lock.gate"))?;
        let deadline = Instant::now() + DEFAULT_LOCK_TIMEOUT;
        wait_lock(&gate, LockMode::Exclusive, deadline)?;
        let file = open_lock_file(&lock_path)?;
        self.close()?;
        match wait_lock(&file, LockMode::Exclusive, deadline) {
            Ok(()) => Ok(DbLock { file, mode: LockMode::Exclusive, admission: Some(gate) }),
            Err(error) => {
                // 入口锁仍由本进程持有：先恢复共享锁和原连接配置，再允许新连接进入。
                let reopen = (|| -> AppResult<()> {
                    wait_lock(&file, LockMode::Shared, deadline)?;
                    let shared = DbLock { file, mode: LockMode::Shared, admission: None };
                    self.conn = Some(connect_existing(&self.file, true)?);
                    self.lock = Some(shared);
                    Ok(())
                })();
                match reopen {
                    Ok(()) => Err(error),
                    Err(reopen_error) => Err(AppError::storage(format!(
                        "{error}；重新打开原数据库失败：{reopen_error}；请退出后重试"
                    ))),
                }
            }
        }
    }

    /// 将维护独占锁转回普通服务的共享锁，若降级失败则关闭连接并停止服务写入。
    pub fn complete_exclusive_maintenance(&mut self, lock: DbLock) -> AppResult<()> {
        match lock.into_shared() {
            Ok(shared) => {
                self.lock = Some(shared);
                Ok(())
            }
            Err(error) => {
                self.conn.take();
                Err(error)
            }
        }
    }

    /// 在维护方仍持有独占锁的前提下完成崩溃回滚重开，并在完成后平滑切换回共享锁。
    pub fn open_after_locked_recovery(file: &Path, exclusive_lock: DbLock) -> AppResult<Self> {
        if exclusive_lock.mode != LockMode::Exclusive {
            return Err(AppError::storage("恢复重开需要持有独占数据库锁"));
        }
        let conn = connect_existing(file, true)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        inspect(&conn, false)?;
        let shared = exclusive_lock.into_shared()?;
        Ok(Self {
            conn: Some(conn),
            file: file.to_path_buf(),
            lock: Some(shared),
        })
    }

    /// 按默认超时打开数据库；根据是否建库、崩溃恢复或版本迁移自动协调跨进程锁。
    pub fn open(file: &Path) -> AppResult<Self> {
        Self::open_with_timeout(file, DEFAULT_LOCK_TIMEOUT)
    }

    /// 按指定锁等待超时打开或初始化数据库；持锁期间校验侧车文件，阻断跨进程恢复竞态。
    pub fn open_with_timeout(file: &Path, timeout: Duration) -> AppResult<Self> {
        let parent = file
            .parent()
            .ok_or_else(|| AppError::storage("数据库路径无效"))?;
        let mut shared = acquire_db_lock(file, LockMode::Shared, timeout)?;
        if !file.exists() || parent.join("restore-state.json").exists() {
            drop(shared);
            let exclusive = acquire_db_lock(file, LockMode::Exclusive, timeout)?;
            if !file.exists() || parent.join("restore-state.json").exists() {
                validate_sqlite_family(file)?;
                recover_interrupted(file)?;
                if !file.exists() {
                    initialize_new_file(file)?;
                } else {
                    upgrade(file, parent)?;
                }
            }
            shared = exclusive.into_shared()?;
        }
        validate_sqlite_family(file)?;
        let needs_maintenance = if rollback_journal_exists(file)? {
            true
        } else {
            let source = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            inspect(&source, false)? < SCHEMA_VERSION
        };
        if needs_maintenance || parent.join("restore-state.json").exists() {
            drop(shared);
            let exclusive = acquire_db_lock(file, LockMode::Exclusive, timeout)?;
            validate_sqlite_family(file)?;
            recover_interrupted(file)?;
            upgrade(file, parent)?;
            shared = exclusive.into_shared()?;
        }

        let conn = connect_existing(file, true)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        inspect(&conn, false)?;
        Ok(Self {
            conn: Some(conn),
            file: file.to_path_buf(),
            lock: Some(shared),
        })
    }
    /// 连接由桌面端准备好的当前版本库，不建库、不迁移、不接管恢复。
    pub(crate) fn open_current(file: &Path, writable: bool) -> AppResult<Self> {
        Self::open_without_maintenance(file, writable, true)
    }

    /// 为升级前快照只读连接受支持版本的原库，保留原来的 schema。
    pub(crate) fn open_for_snapshot(file: &Path) -> AppResult<Self> {
        Self::open_without_maintenance(file, false, false)
    }

    /// 在共享锁下检查原库和恢复标记；只读模式在 SQLite 层禁止业务写入。
    fn open_without_maintenance(file: &Path, writable: bool, require_current: bool) -> AppResult<Self> {
        let parent = file.parent().ok_or_else(|| AppError::storage("数据库路径无效"))?;
        let shared = acquire_db_lock(file, LockMode::Shared, DEFAULT_LOCK_TIMEOUT)?;
        match fs::symlink_metadata(parent.join("restore-state.json")) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(error.into()),
            Ok(_) => return Err(AppError::storage("数据库有未处理的恢复标记，请先启动对应桌面端")),
        }
        validate_sqlite_family(file)?;
        if !file.is_file() {
            return Err(AppError::storage("数据库不存在，请先启动对应桌面端初始化"));
        }
        let conn = connect_existing(file, writable)?;
        if inspect(&conn, false)? != SCHEMA_VERSION && require_current {
            return Err(AppError::storage("数据库结构版本需要升级，请先启动对应桌面端"));
        }
        Ok(Self { conn: Some(conn), file: file.to_path_buf(), lock: Some(shared) })
    }

    pub fn snapshot(&self, target: &Path) -> AppResult<()> {
        create_snapshot(self.connection()?, target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_upgrade_inspection_rolls_back_new_schema() {
        let mut conn = Connection::open_in_memory().unwrap();
        // 构造缺失 v9 结项表的结构：v10 SQL 可以执行，最终结构检查必须失败并回滚。
        for sql in MIGRATIONS.iter().take(8) {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "application_id", APPLICATION_ID).unwrap();
        conn.pragma_update(None, "user_version", 9).unwrap();
        let error = migrate(&mut conn, 9).unwrap_err();
        assert!(error.message.contains("closeout_records"), "{error}");
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(version, 9);
        let count: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE name = 'plan_imports'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }
}
