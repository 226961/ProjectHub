use project_hub_core::{common, database::Database, error, projects};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

struct Fixture {
    db: Database,
    _dir: tempfile::TempDir,
}
impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("artifacts/tmp/tauri/projects");
        fs::create_dir_all(&root).unwrap();
        let dir = tempfile::tempdir_in(root).unwrap();
        let db = Database::open(&dir.path().join("app.sqlite")).unwrap();
        Self { db, _dir: dir }
    }
    fn call(&mut self, channel: &str, input: Value) -> error::AppResult<Value> {
        projects::dispatch(self.db.connection_mut().unwrap(), channel, input)
    }
    fn ok(&mut self, channel: &str, input: Value) -> Value {
        self.call(channel, input).unwrap()
    }
    fn create(&mut self, name: &str) -> String {
        self.ok(
            "projects:save",
            json!({"request_id": req(), "data": {"name":name}}),
        )["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn phase(&mut self, p: &str, name: &str) -> String {
        self.ok(
            "projects:save-phase",
            json!({"request_id":req(),"project_id":p,"data":{"name":name}}),
        )["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn task(&mut self, p: &str, ph: Option<&str>) -> String {
        self.ok(
            "projects:save-task",
            json!({"request_id":req(),"project_id":p,"data":{"title":"任务", "phase_id":ph}}),
        )["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn requirement(&mut self, p: &str) -> String {
        self.ok(
            "requirements:save",
            json!({"request_id":req(),"project_id":p,"data":{"title":"原始需求"}}),
        )["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn detail(&mut self, p: &str) -> Value {
        self.ok("projects:detail", json!({"project_id":p}))
    }
    fn task_row(&mut self, p: &str, t: &str) -> Value {
        self.detail(p)["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == t)
            .unwrap()
            .clone()
    }
    fn line(&mut self, p: &str, ph: Option<&str>, t: Option<&str>) -> error::AppResult<Value> {
        let rev = self.detail(p)["project"]["revision"].clone();
        self.call("projects:mainline",json!({"request_id":req(),"project_id":p,"expected_revision":rev,"phase_id":ph,"task_id":t,"reason":"用户调整"}))
    }
    fn state(&mut self, p: &str, t: &str, status: &str, reason: &str) -> error::AppResult<Value> {
        let rev = self.task_row(p, t)["revision"].clone();
        self.call("projects:task-transition",json!({"request_id":req(),"project_id":p,"task_id":t,"expected_revision":rev,"status":status,"reason":reason}))
    }
    fn count(&self, table: &str) -> i64 {
        self.db
            .connection()
            .unwrap()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
}
fn req() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn code(result: error::AppResult<Value>, expected: &str) {
    assert_eq!(result.unwrap_err().code, expected);
}

#[test]
fn action_summary_reuses_memory_and_limits_real_blockers_and_open_issues() {
    let mut f = Fixture::new();
    let p = f.create("行动摘要");
    let other = f.create("无记录项目");
    let phase = f.phase(&p, "阶段");
    let focus = f.task(&p, Some(&phase));
    f.line(&p, Some(&phase), Some(&focus)).unwrap();
    project_hub_core::memory::dispatch(f.db.connection_mut().unwrap(), "memory:save",
        json!({"project_id":p,"request_id":req(),"data":{"next_step":"等待人工确认范围","constraints":"不应在首页加载的其他记忆字段"}})).unwrap();
    for i in 0..4 {
        let task = f.task(&p, None);
        f.state(&p, &task, "IN_PROGRESS", "开始").unwrap();
        f.state(&p, &task, "BLOCKED", &format!("原因 {i} {}", "长原因".repeat(100))).unwrap();
        project_hub_core::memory::dispatch(f.db.connection_mut().unwrap(), "memory:issue-save",
            json!({"project_id":p,"request_id":req(),"data":{"title":format!("问题 {i}"),"details":"问题依据".repeat(100)}})).unwrap();
    }
    project_hub_core::memory::dispatch(f.db.connection_mut().unwrap(), "memory:issue-save",
        json!({"project_id":p,"request_id":req(),"data":{"title":"已解决问题","resolved":true}})).unwrap();
    let before = f.detail(&p);
    let memory_before = project_hub_core::memory::dispatch(f.db.connection_mut().unwrap(), "memory:detail", json!({"project_id":p})).unwrap();
    let history_count = f.count("activity_logs");
    let list = f.ok("projects:list", Value::Null);
    let summary = &list.as_array().unwrap().iter().find(|row| row["id"] == p).unwrap()["action_summary"];
    assert_eq!(summary, &before["action_summary"]);
    assert_eq!(summary["memory"]["next_step"], "等待人工确认范围");
    assert_eq!(summary["memory"]["updated_at"], memory_before["memory"]["updated_at"]);
    assert_eq!(summary["memory"].as_object().unwrap().len(), 2);
    assert_eq!(summary["blocked_tasks"].as_array().unwrap().len(), 3);
    assert_eq!(summary["open_issue_count"], 4);
    assert_eq!(summary["open_issues"].as_array().unwrap().len(), 3);
    assert!(summary["blocked_tasks"][0]["reason"].as_str().unwrap().chars().count() <= 240);
    let absent = &list.as_array().unwrap().iter().find(|row| row["id"] == other).unwrap()["action_summary"];
    assert_eq!(absent, &json!({"memory":null,"blocked_tasks":[],"open_issue_count":0,"open_issues":[]}));
    f.line(&p, Some(&phase), None).unwrap();
    let after = f.detail(&p);
    assert_eq!(after["action_summary"]["memory"], summary["memory"]);
    assert_eq!(f.count("activity_logs"), history_count + 1);
    let memory_after = project_hub_core::memory::dispatch(f.db.connection_mut().unwrap(), "memory:detail", json!({"project_id":p})).unwrap();
    assert_eq!(memory_before, memory_after);
}

#[test]
fn project_progress_uses_current_status_and_real_acceptance_eligibility() {
    let mut f = Fixture::new();
    let project = f.create("混合状态");
    let empty = f.create("空项目");
    let direct = f.create("无阶段");
    f.task(&direct, None);
    let phase = f.phase(&project, "当前阶段");
    let empty_phase = f.phase(&project, "空阶段");
    let excluded_phase = f.phase(&project, "仅延期取消");
    let active = f.task(&project, Some(&phase));
    let accepted = f.task(&project, Some(&phase));
    let ready = f.task(&project, Some(&phase));
    let partial = f.task(&project, None);
    let deferred = f.task(&project, Some(&excluded_phase));
    let cancelled = f.task(&project, Some(&excluded_phase));
    f.task(&project, None);
    f.requirement(&project);
    f.line(&project, Some(&phase), Some(&active)).unwrap();
    f.state(&project, &active, "IN_PROGRESS", "开始").unwrap();
    f.state(&project, &active, "BLOCKED", "需要设备").unwrap();
    f.state(&project, &deferred, "DEFERRED", "计划延期").unwrap();
    f.state(&project, &cancelled, "CANCELLED", "不再需要").unwrap();
    for (task, full, accept) in [(&accepted, true, true), (&ready, true, false), (&partial, false, false)] {
        f.state(&project, task, "IN_PROGRESS", "开始").unwrap();
        let mut record = json!({"project_id":project,"task_id":task,"expected_revision":f.task_row(&project, task)["revision"],"request_id":req(),
            "execution":{"actor":"隔离验证","outcome":"SUCCESS","summary":"实现完成","state":"v1"},
            "verification":{"method":"TEST","scope":"任务范围","state":"v1","passed":true,"covers_scope":full,"notes":"真实测试夹具"}});
        if accept {
            record["acceptance"] = json!({"passed":true,"notes":"隔离用例"});
        }
        project_hub_core::lifecycle::dispatch(f.db.connection_mut().unwrap(), "flow:record", record).unwrap();
    }
    let detail = f.detail(&project);
    let progress = &detail["progress"];
    assert_eq!(progress["task_count"], 7);
    assert_eq!(progress["regular_task_count"], 5);
    assert_eq!(progress["status_counts"], json!({"PLANNED":1,"IN_PROGRESS":0,"BLOCKED":1,"IMPLEMENTED":1,"VERIFIED":1,"ACCEPTED":1,"DEFERRED":1,"CANCELLED":1}));
    assert_eq!(detail["pending_acceptance_task_ids"], json!([ready]));
    assert_eq!(detail["phase_progress"][&phase]["task_count"], 3);
    assert_eq!(detail["phase_progress"][&phase]["status_counts"]["ACCEPTED"], 1);
    assert_eq!(detail["phase_progress"][&empty_phase]["task_count"], 0);
    assert_eq!(detail["phase_progress"][&excluded_phase]["task_count"], 2);
    assert_eq!(detail["phase_progress"][&excluded_phase]["regular_task_count"], 0);
    assert_eq!(detail["unassigned_progress"]["task_count"], 2);
    assert_eq!(detail["unassigned_progress"]["regular_task_count"], 2);
    assert_eq!(detail["unassigned_progress"]["status_counts"]["IMPLEMENTED"], 1);
    assert_eq!(detail["unassigned_progress"]["status_counts"]["PLANNED"], 1);
    let assigned = detail["phase_progress"].as_object().unwrap().values()
        .map(|p| p["task_count"].as_i64().unwrap()).sum::<i64>();
    assert_eq!(assigned + detail["unassigned_progress"]["task_count"].as_i64().unwrap(), 7);
    let list = f.ok("projects:list", Value::Null);
    let summary = |id: &str| list.as_array().unwrap().iter().find(|row| row["id"] == id).unwrap();
    let row = summary(&project);
    for key in ["task_count", "regular_task_count", "status_counts"] {
        assert_eq!(row[key], progress[key]);
    }
    assert_eq!(row["phase_count"], 3);
    assert_eq!(row["current_phase_name"], "当前阶段");
    assert_eq!(row["focus_task_title"], "任务");
    assert_eq!(row["pending_acceptance_count"], 1);
    assert_eq!(row["new_requirement_count"], 1);
    assert_eq!(summary(&empty)["task_count"], 0);
    assert_eq!(summary(&direct)["phase_count"], 0);
    assert_eq!(summary(&direct)["task_count"], 1);
    let direct_detail = f.detail(&direct);
    assert_eq!(direct_detail["unassigned_progress"], direct_detail["progress"]);
    assert_eq!(direct_detail["phase_progress"], json!({}));
    let empty_detail = f.detail(&empty);
    assert_eq!(empty_detail["unassigned_progress"]["task_count"], 0);
    assert_eq!(empty_detail["unassigned_progress"]["status_counts"]["ACCEPTED"], 0);
    let revision = f.task_row(&project, &accepted)["revision"].clone();
    f.ok("projects:task-transition", json!({"project_id":project,"task_id":accepted,"expected_revision":revision,
        "request_id":req(),"status":"IN_PROGRESS","reopen_confirmed":true,"reopen_reason":"重新调整范围"}));
    let reopened = f.detail(&project);
    assert_eq!(reopened["progress"]["status_counts"]["ACCEPTED"], 0);
    assert_eq!(reopened["phase_progress"][&phase]["status_counts"]["IN_PROGRESS"], 1);
    assert_eq!(reopened["pending_acceptance_task_ids"], json!([ready]));
    for field in ["status", "current_phase_id", "focus_task_id"] {
        assert_eq!(reopened["project"][field], detail["project"][field]);
    }
}

#[test]
fn normalized_defaults_replay_across_restart_and_conflict() {
    let mut f = Fixture::new();
    let input = json!({"request_id":req(),"data":{"name":"\u{feff} 项目 \u{feff}","tags":[" Rust ","Rust"]}});
    let result = f.ok("projects:save", input.clone());
    let p = result["id"].as_str().unwrap();
    let d = f.detail(p);
    assert_eq!(d["project"]["name"], "项目");
    assert_eq!(d["project"]["tags"], json!(["Rust"]));
    assert_eq!(d["project"]["directory"], Value::Null);
    assert_eq!(d["project"]["priority"], 1);
    let mut normalized = input.clone();
    normalized["data"]["name"] = json!("项目");
    normalized["data"]["tags"] = json!(["Rust", "Rust"]);
    normalized["data"]["goal"] = json!("");
    normalized["id"] = Value::Null;
    assert_eq!(f.ok("projects:save", normalized), result);
    let file = f.db.file.clone();
    f.db.close().unwrap();
    f.db = Database::open(&file).unwrap();
    assert_eq!(f.ok("projects:save", input.clone()), result);
    assert_eq!(f.count("activity_logs"), 1);
    let mut different = input;
    different["data"]["name"] = json!("另一份内容");
    code(f.call("projects:save", different), "CONFLICT");
    assert_eq!(
        f.ok("projects:list", Value::Null).as_array().unwrap().len(),
        1
    );
}

#[test]
fn strict_zod_shapes_utf16_nullability_and_safe_integers() {
    let mut f = Fixture::new();
    let p = f.create("项目");
    for input in [
        json!({"request_id":req(),"data":{"name":" "}}),
        json!({"request_id":req(),"data":{"name":"🙂".repeat(51)}}),
        json!({"request_id":req(),"extra":true,"data":{"name":"a"}}),
        json!({"request_id":req(),"data":{"name":"a","unknown":1}}),
        json!({"request_id":req(),"data":{"name":"a","goal":null}}),
        json!({"request_id":"00000000000000000000000000000000","data":{"name":"a"}}),
        json!({"request_id":req(),"expected_revision":9007199254740992_i64,"data":{"name":"a"}}),
        json!({"request_id":req(),"data":{"name":"a","priority":1.5}}),
    ] {
        code(f.call("projects:save", input), "INVALID_INPUT");
    }
    code(f.call("projects:mainline",json!({"request_id":req(),"project_id":p,"expected_revision":1,"reason":"缺少 nullable 必填字段"})),"INVALID_INPUT");
    code(f.call("projects:mainline",json!({"request_id":req(),"project_id":p,"expected_revision":1,"phase_id":null,"task_id":null,"reason":" \u{feff}"})),"INVALID_INPUT");
    code(
        f.call("projects:detail", json!({"project_id":p,"extra":0})),
        "INVALID_INPUT",
    );
    code(f.call("projects:list", json!({})), "INVALID_INPUT");
    code(f.call("decisions:list", Value::Null), "INVALID_INPUT");
    code(
        f.call("projects:choose-directory", Value::Null),
        "INVALID_INPUT",
    );
    f.ok("projects:save",json!({"request_id":req(),"id":p,"expected_revision":1.0,"data":{"name":"🙂".repeat(50),"priority":2.0}}));
    assert_eq!(f.count("projects"), 1);
}

#[test]
fn win32_directory_normalization_uniqueness_and_relink() {
    let mut f = Fixture::new();
    let p = f.ok(
        "projects:save",
        json!({"request_id":req(),"data":{"name":"A","directory":" D:/Code/../Code/Example// "}}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(f.detail(&p)["project"]["directory"], r"D:\Code\Example");
    code(
        f.call(
            "projects:save",
            json!({"request_id":req(),"data":{"name":"B","directory":r"d:\code\example\"}}),
        ),
        "BUSINESS_RULE",
    );
    for directory in ["relative", "C:relative", "../other", "D:\\a\0b"] {
        code(
            f.call(
                "projects:save",
                json!({"request_id":req(),"data":{"name":"非法","directory":directory}}),
            ),
            "BUSINESS_RULE",
        );
    }
    code(f.call("projects:save",json!({"request_id":req(),"id":p,"expected_revision":1,"data":{"name":"A","directory":null}})),"BUSINESS_RULE");
    let input = json!({"request_id":req(),"project_id":p,"expected_revision":1,"directory":r"\\server\share\a\..\","confirmed_same_project":true});
    f.ok("data:relink", input.clone());
    assert_eq!(f.detail(&p)["project"]["directory"], "\\\\server\\share\\");
    assert_eq!(f.ok("data:relink", input), json!({"id":p}));
    let h = f.detail(&p)["history"][0].clone();
    assert_eq!(h["action"], "project.relinked");
    let before: Value = serde_json::from_str(h["before_json"].as_str().unwrap()).unwrap();
    assert_eq!(before, json!({"directory":r"D:\Code\Example"}));
    for directory in ["C:/a/../", "/folder/../", "\\\\server\\another-share"] {
        let id = f.ok(
            "projects:save",
            json!({"request_id":req(),"data":{"name":"root","directory":directory}}),
        )["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(f.detail(&id)["project"]["directory"]
            .as_str()
            .unwrap()
            .ends_with('\\'));
    }
    code(f.call("data:relink",json!({"request_id":req(),"project_id":p,"expected_revision":2,"directory":"D:/other","confirmed_same_project":false})),"INVALID_INPUT");
}

#[test]
fn directory_dedup_normalizes_legacy_paths_without_rewriting_them() {
    let mut f = Fixture::new();
    let owner = f.create("历史项目");
    let legacy = format!("Z:/missing-{}/parent/../project//", req());
    f.db.connection().unwrap().execute(
        "UPDATE projects SET directory=?1 WHERE id=?2",
        rusqlite::params![legacy, owner],
    ).unwrap();
    let before = f.detail(&owner);
    let history = f.count("activity_logs");
    let receipts = f.count("mutation_requests");
    let normalized = legacy.replace("parent/../", "").to_ascii_lowercase();
    code(f.call("projects:save", json!({"request_id":req(),"data":{
        "name":"重复绑定","directory":normalized
    }})), "BUSINESS_RULE");
    assert_eq!(f.detail(&owner), before);
    assert_eq!(f.count("projects"), 1);
    assert_eq!(f.count("activity_logs"), history);
    assert_eq!(f.count("mutation_requests"), receipts);
}

#[cfg(windows)]
mod directory_aliases {
    use super::*;
    use std::{path::Path, process::Command};

    /// 在隔离夹具内建立真实 NTFS 目录联接；失败时直接让测试失败，不跳过路径验证。
    fn junction(f: &Fixture, target: &Path, name: &str) -> PathBuf {
        let alias = f._dir.path().join(name);
        let output = Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(alias.to_str().unwrap().replace('/', "\\"))
            .arg(target.to_str().unwrap().replace('/', "\\"))
            .output()
            .unwrap();
        assert!(output.status.success(), "创建测试目录联接失败：{:?}", output);
        assert_eq!(fs::canonicalize(&alias).unwrap(), fs::canonicalize(target).unwrap());
        alias
    }

    /// 通过真实项目保存入口登记路径，返回业务响应，便于断言冲突和事务回滚。
    fn bind(f: &mut Fixture, path: &Path) -> error::AppResult<Value> {
        f.call("projects:save", json!({"request_id":req(),"data":{
            "name":"路径去重夹具","directory":path.to_str().unwrap()
        }}))
    }

    /// 使用当前项目修订构造显式确认的重新关联请求，不修改正式数据库。
    fn relink_input(f: &mut Fixture, project: &str, path: &Path) -> Value {
        json!({"request_id":req(),"project_id":project,
            "expected_revision":f.detail(project)["project"]["revision"],
            "directory":path.to_str().unwrap(),"confirmed_same_project":true})
    }

    #[test]
    fn directory_dedup_rejects_junction_aliases_in_both_binding_orders() {
        for alias_first in [false, true] {
            let mut f = Fixture::new();
            let real = f._dir.path().join("real");
            fs::create_dir(&real).unwrap();
            let alias = junction(&f, &real, "alias");
            let (first, duplicate) = if alias_first { (&alias, &real) } else { (&real, &alias) };
            let owner = bind(&mut f, first).unwrap()["id"].as_str().unwrap().to_owned();
            let before = f.detail(&owner);
            let receipts = f.count("mutation_requests");
            code(bind(&mut f, duplicate), "BUSINESS_RULE");
            let extended = fs::canonicalize(&real).unwrap();
            code(bind(&mut f, &extended), "BUSINESS_RULE");
            assert_eq!(f.detail(&owner), before);
            assert_eq!(f.count("projects"), 1);
            assert_eq!(f.count("mutation_requests"), receipts);
        }
    }

    #[test]
    fn directory_dedup_checks_legacy_aliases_without_changing_saved_records() {
        let mut f = Fixture::new();
        let real = f._dir.path().join("real");
        fs::create_dir(&real).unwrap();
        let alias = junction(&f, &real, "alias");
        let owner = f.create("历史联接");
        let legacy = format!("{}/./", alias.to_str().unwrap().replace('\\', "/"));
        f.db.connection().unwrap().execute(
            "UPDATE projects SET directory=?1 WHERE id=?2",
            rusqlite::params![legacy, owner],
        ).unwrap();
        let before = f.detail(&owner);
        code(bind(&mut f, &real), "BUSINESS_RULE");
        assert_eq!(f.detail(&owner), before);
        assert_eq!(f.count("projects"), 1);
    }

    #[test]
    fn directory_dedup_resolves_existing_ancestors_for_missing_descendants() {
        let mut f = Fixture::new();
        let real = f._dir.path().join("real");
        fs::create_dir(&real).unwrap();
        let alias = junction(&f, &real, "alias");
        let future = real.join("not-created/nested");
        let owner = bind(&mut f, &future).unwrap()["id"].as_str().unwrap().to_owned();
        let before = f.detail(&owner);
        code(bind(&mut f, &alias.join("not-created/nested")), "BUSINESS_RULE");
        bind(&mut f, &alias.join("not-created/nested-other")).unwrap();
        assert!(!future.exists(), "登记目录不能创建项目源码目录");
        assert_eq!(f.detail(&owner), before);
        assert_eq!(f.count("projects"), 2);
    }

    #[test]
    fn directory_dedup_relink_conflicts_roll_back_and_failed_requests_can_retry() {
        let mut f = Fixture::new();
        let real = f._dir.path().join("real");
        fs::create_dir(&real).unwrap();
        let alias = junction(&f, &real, "alias");
        let owner = bind(&mut f, &real).unwrap()["id"].as_str().unwrap().to_owned();
        let other = f.create("待重新关联");
        let before = f.detail(&other);
        let history = f.count("activity_logs");
        let receipts = f.count("mutation_requests");
        let input = relink_input(&mut f, &other, &alias);
        code(f.call("data:relink", input.clone()), "BUSINESS_RULE");
        assert_eq!(f.detail(&other), before);
        assert_eq!(f.count("activity_logs"), history);
        assert_eq!(f.count("mutation_requests"), receipts);
        // 使用同一失败请求号改填未占用路径，证明失败未写入幂等回执。
        let mut retry = input;
        retry["directory"] = json!(f._dir.path().join("other").to_str().unwrap());
        let result = f.ok("data:relink", retry.clone());
        let after = f.detail(&other);
        assert_eq!(f.ok("data:relink", retry.clone()), result);
        let file = f.db.file.clone();
        f.db.close().unwrap();
        f.db = Database::open(&file).unwrap();
        assert_eq!(f.ok("data:relink", retry), result);
        assert_eq!(f.detail(&other), after);
        assert_eq!(f.detail(&owner)["project"]["directory"], real.to_str().unwrap().replace('/', "\\"));
    }

    #[test]
    fn directory_dedup_excludes_self_without_bypassing_relink_confirmation_or_revision() {
        let mut f = Fixture::new();
        let real = f._dir.path().join("real");
        fs::create_dir(&real).unwrap();
        let alias = junction(&f, &real, "alias");
        let owner = bind(&mut f, &real).unwrap()["id"].as_str().unwrap().to_owned();
        let mut save = json!({"request_id":req(),"id":owner,"expected_revision":1,
            "data":{"name":"仅编辑名称","directory":real.to_str().unwrap()}});
        f.ok("projects:save", save.clone());
        save["request_id"] = json!(req());
        save["expected_revision"] = json!(2);
        save["data"]["directory"] = json!(alias.to_str().unwrap());
        code(f.call("projects:save", save), "BUSINESS_RULE");
        let input = relink_input(&mut f, &owner, &alias);
        let mut unconfirmed = input.clone();
        unconfirmed["confirmed_same_project"] = json!(false);
        code(f.call("data:relink", unconfirmed), "INVALID_INPUT");
        let mut stale = input.clone();
        stale["expected_revision"] = json!(1);
        code(f.call("data:relink", stale), "CONFLICT");
        let result = f.ok("data:relink", input.clone());
        let after = f.detail(&owner);
        assert_eq!(after["project"]["directory"], alias.to_str().unwrap().replace('/', "\\"));
        assert_eq!(after["project"]["revision"], 3);
        assert_eq!(after["history"][0]["action"], "project.relinked");
        assert_eq!(f.ok("data:relink", input), result);
        assert_eq!(f.detail(&owner), after);
        assert_eq!(f.count("projects"), 1);
    }
}

#[test]
fn project_history_failure_rolls_back_and_same_request_retries() {
    let mut f = Fixture::new();
    let input = json!({"request_id":req(),"data":{"name":"atomic"}});
    f.db.connection().unwrap().execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON activity_logs BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    code(f.call("projects:save", input.clone()), "STORAGE_ERROR");
    assert_eq!(f.count("projects"), 0);
    assert_eq!(f.count("mutation_requests"), 0);
    f.db.connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_history")
        .unwrap();
    f.ok("projects:save", input);
    assert_eq!(f.count("activity_logs"), 1);
}

#[test]
fn revisions_cross_project_guards_and_mainline_reason() {
    let mut f = Fixture::new();
    let a = f.create("A");
    let b = f.create("B");
    let pa = f.phase(&a, "阶段");
    let pb = f.phase(&b, "其他阶段");
    let tb = f.task(&b, Some(&pb));
    code(
        f.call(
            "projects:save-task",
            json!({"request_id":req(),"project_id":a,"data":{"title":"跨项目","phase_id":pb}}),
        ),
        "BUSINESS_RULE",
    );
    code(f.line(&a, Some(&pb), None), "BUSINESS_RULE");
    code(f.line(&a, Some(&pa), Some(&tb)), "BUSINESS_RULE");
    let ta = f.task(&a, Some(&pa));
    f.line(&a, Some(&pa), Some(&ta)).unwrap();
    let old = f.detail(&a)["project"]["revision"].clone();
    for status in ["PAUSED", "ARCHIVED", "ACTIVE"] {
        let rev = f.detail(&a)["project"]["revision"].clone();
        f.ok(
            "projects:status",
            json!({"request_id":req(),"project_id":a,"expected_revision":rev,"status":status}),
        );
        assert_eq!(f.detail(&a)["project"]["focus_task_id"], ta);
    }
    code(
        f.call(
            "projects:status",
            json!({"request_id":req(),"project_id":a,"expected_revision":old,"status":"PAUSED"}),
        ),
        "CONFLICT",
    );
    let edit = json!({"request_id":req(),"project_id":a,"id":pa,"expected_revision":1,"data":{"name":"阶段","goal":"新目标"}});
    code(f.call("projects:save-phase", edit.clone()), "BUSINESS_RULE");
    let mut edit = edit;
    edit["reason"] = json!("确认范围");
    f.ok("projects:save-phase", edit);
    code(f.call("projects:save-phase",json!({"request_id":req(),"project_id":a,"id":pa,"expected_revision":1,"data":{"name":"覆盖"}})),"CONFLICT");
}

#[test]
fn focus_movement_and_cancel_are_atomic_and_logged() {
    let mut f = Fixture::new();
    let p = f.create("A");
    let ph = f.phase(&p, "当前");
    let next = f.phase(&p, "下一阶段");
    let t = f.task(&p, Some(&ph));
    f.line(&p, Some(&ph), Some(&t)).unwrap();
    let mut edit = json!({"request_id":req(),"project_id":p,"id":t,"expected_revision":1,"data":{"title":"任务","phase_id":next}});
    code(f.call("projects:save-task", edit.clone()), "BUSINESS_RULE");
    edit["reason"] = json!("移动排期");
    f.ok("projects:save-task", edit);
    let d = f.detail(&p);
    assert_eq!(d["project"]["current_phase_id"], ph);
    assert!(d["project"]["focus_task_id"].is_null());
    assert_eq!(d["tasks"][0]["work_epoch"], 1);
    f.line(&p, Some(&next), Some(&t)).unwrap();
    code(f.state(&p, &t, "CANCELLED", ""), "BUSINESS_RULE");
    let before = f.detail(&p);
    let receipts = f.count("mutation_requests");
    f.db.connection().unwrap().execute_batch("CREATE TRIGGER fail_task_history BEFORE INSERT ON activity_logs WHEN NEW.action='task.status' BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    code(f.state(&p, &t, "CANCELLED", "不做了"), "STORAGE_ERROR");
    assert_eq!(f.detail(&p), before);
    assert_eq!(f.count("mutation_requests"), receipts);
    f.db.connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_task_history")
        .unwrap();
    f.state(&p, &t, "CANCELLED", "不做了").unwrap();
    assert!(f.detail(&p)["project"]["focus_task_id"].is_null());
    code(f.line(&p, Some(&next), Some(&t)), "BUSINESS_RULE");
}

#[test]
fn blocked_resume_and_reopening_work_epochs_match_t2() {
    let mut f = Fixture::new();
    let p = f.create("A");
    let t = f.task(&p, None);
    code(f.state(&p, &t, "RESUME", ""), "BUSINESS_RULE");
    code(f.state(&p, &t, "BLOCKED", ""), "BUSINESS_RULE");
    f.state(&p, &t, "IN_PROGRESS", "").unwrap();
    assert_eq!(f.task_row(&p, &t)["work_epoch"], 2);
    f.state(&p, &t, "BLOCKED", "等待接口").unwrap();
    f.state(&p, &t, "BLOCKED", "等待文档").unwrap();
    assert_eq!(f.task_row(&p, &t)["resume_status"], "IN_PROGRESS");
    let count = f.count("activity_logs");
    f.state(&p, &t, "BLOCKED", "等待文档").unwrap();
    assert_eq!(f.count("activity_logs"), count);
    f.state(&p, &t, "RESUME", "").unwrap();
    let row = f.task_row(&p, &t);
    assert_eq!(row["status"], "IN_PROGRESS");
    assert_eq!(row["work_epoch"], 2);
    assert!(row["resume_status"].is_null());
    assert_eq!(row["block_reason"], "");
    for state in ["IMPLEMENTED", "VERIFIED", "ACCEPTED"] {
        code(f.state(&p, &t, state, "证据不能伪造"), "BUSINESS_RULE");
    }
    f.state(&p, &t, "PLANNED", "").unwrap();
    f.state(&p, &t, "IN_PROGRESS", "").unwrap();
    assert_eq!(f.task_row(&p, &t)["work_epoch"], 3);
}

#[test]
fn requirement_conversion_is_atomic_idempotent_and_keeps_mainline() {
    let mut f = Fixture::new();
    let p = f.create("A");
    let ph = f.phase(&p, "阶段");
    let t = f.task(&p, Some(&ph));
    f.line(&p, Some(&ph), Some(&t)).unwrap();
    let r = f.requirement(&p);
    let input = json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":1,"data":{"title":"确认后的任务","scope":"范围","acceptance":"验收"}});
    let before = f.detail(&p);
    let receipts = f.count("mutation_requests");
    f.db.connection().unwrap().execute_batch("CREATE TRIGGER fail_conversion BEFORE INSERT ON activity_logs WHEN NEW.action='requirement.converted' BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    code(
        f.call("requirements:convert", input.clone()),
        "STORAGE_ERROR",
    );
    assert_eq!(f.detail(&p), before);
    assert_eq!(f.count("mutation_requests"), receipts);
    f.db.connection()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_conversion")
        .unwrap();
    let result = f.ok("requirements:convert", input.clone());
    let count = f.count("activity_logs");
    let mut retry = input.clone();
    retry["request_id"] = json!(req());
    retry["data"]["title"] = json!("不可覆盖原任务");
    assert_eq!(f.ok("requirements:convert", retry), result);
    let file = f.db.file.clone();
    f.db.close().unwrap();
    f.db = Database::open(&file).unwrap();
    assert_eq!(f.ok("requirements:convert", input.clone()), result);
    assert_eq!(f.count("activity_logs"), count);
    let task = f.task_row(&p, result["id"].as_str().unwrap());
    assert_eq!(task["title"], "确认后的任务");
    assert_eq!(task["status"], "PLANNED");
    assert!(task["phase_id"].is_null());
    let d = f.detail(&p);
    assert_eq!(d["project"]["focus_task_id"], t);
    assert_eq!(d["requirements"][0]["title"], "原始需求");
    assert_eq!(d["requirements"][0]["converted_task_id"], result["id"]);
    let entries = d["history"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|h| h["request_id"] == input["request_id"])
        .collect::<Vec<_>>();
    assert_eq!(entries.len(), 2);
    code(f.call("requirements:save",json!({"request_id":req(),"project_id":p,"id":r,"expected_revision":2,"data":{"title":"改原文"}})),"BUSINESS_RULE");
    code(f.call("requirements:transition",json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":2,"status":"NEW"})),"BUSINESS_RULE");
}

#[test]
fn requirement_states_stale_edits_cross_project_and_summary() {
    let mut f = Fixture::new();
    let p = f.create("A");
    let other = f.create("B");
    let ph = f.phase(&other, "其他");
    let r = f.requirement(&p);
    code(f.call("requirements:convert",json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":1,"data":{"title":"任务","phase_id":ph}})),"BUSINESS_RULE");
    code(f.call("requirements:transition",json!({"request_id":req(),"project_id":other,"requirement_id":r,"expected_revision":1,"status":"DEFERRED"})),"BUSINESS_RULE");
    f.ok("requirements:transition",json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":1,"status":"DEFERRED","reason":"以后做"}));
    for (revision, status, expected) in [
        (1, "NEW", "CONFLICT"),
        (2, "REJECTED", "BUSINESS_RULE"),
        (2, "CONVERTED", "INVALID_INPUT"),
    ] {
        code(f.call("requirements:transition",json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":revision,"status":status})),expected);
    }
    code(f.call("requirements:convert",json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":2,"data":{"title":"任务"}})),"BUSINESS_RULE");
    f.ok("requirements:transition",json!({"request_id":req(),"project_id":p,"requirement_id":r,"expected_revision":2,"status":"NEW"}));
    let all = f.ok("projects:list", Value::Null);
    let summary = all
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == p)
        .unwrap();
    assert_eq!(summary["new_requirement_count"], 1);
    assert_eq!(summary["task_count"], 0);
    let recent = f.ok("data:recent", Value::Null);
    assert_eq!(recent[0]["action"], "requirement.status");
    assert_eq!(recent[0]["project_name"], "A");
    assert_eq!(recent[0].as_object().unwrap().len(), 6);
}

// Seed real v4 execution rows to exercise T2 invalidation without duplicating lifecycle code.
fn seed_execution(f: &mut Fixture, p: &str, t: &str, status: &str) -> String {
    let execution = req();
    let epoch = f.task_row(p, t)["work_epoch"].as_i64().unwrap();
    f.db.connection().unwrap().execute("INSERT INTO executions(id,project_id,task_id,work_epoch,actor,outcome,summary,state,created_at) VALUES(?1,?2,?3,?4,'test','SUCCESS','historical evidence','v1',?5)",rusqlite::params![execution,p,t,epoch,common::now()]).unwrap();
    f.db.connection()
        .unwrap()
        .execute(
            "UPDATE tasks SET status=?1,current_execution_id=?2 WHERE id=?3",
            rusqlite::params![status, execution, t],
        )
        .unwrap();
    execution
}

#[test]
fn all_five_content_fields_invalidate_completion_but_keep_historical_execution() {
    let mut f = Fixture::new();
    let p = f.create("A");
    for state in ["IMPLEMENTED", "VERIFIED", "ACCEPTED"] {
        for field in ["title", "description", "scope", "non_goals", "acceptance"] {
            let t = f.task(&p, None);
            let execution = seed_execution(&mut f, &p, &t, state);
            let old = common::one(
                f.db.connection().unwrap(),
                "SELECT * FROM executions WHERE id=?1",
                [&execution],
            )
            .unwrap()
            .unwrap();
            let mut data = json!({"title":"任务"});
            data[field] = json!(format!("修改 {field}"));
            let mut input =
                json!({"request_id":req(),"project_id":p,"id":t,"expected_revision":1,"data":data});
            let before = f.detail(&p);
            let receipts = f.count("mutation_requests");
            code(f.call("projects:save-task", input.clone()), "BUSINESS_RULE");
            input["impact_confirmed"] = json!(true);
            if state == "ACCEPTED" {
                code(f.call("projects:save-task", input.clone()), "BUSINESS_RULE");
                input["reopen_confirmed"] = json!(true);
                input["reopen_reason"] = json!(" \u{feff}");
                code(f.call("projects:save-task", input.clone()), "BUSINESS_RULE");
                input["reopen_reason"] = json!(" 涉及旧验收要求，开始新轮次 ");
            }
            assert_eq!(f.detail(&p), before);
            assert_eq!(f.count("mutation_requests"), receipts);
            let mut stale = input.clone();
            stale["expected_revision"] = json!(2);
            code(f.call("projects:save-task", stale), "CONFLICT");
            assert_eq!(f.detail(&p), before);
            f.ok("projects:save-task", input.clone());
            if state == "ACCEPTED" {
                let history = &f.detail(&p)["history"][0];
                assert_eq!(history["reason"], "涉及旧验收要求，开始新轮次");
            }
            let task = f.task_row(&p, &t);
            assert_eq!(task["work_epoch"], 2, "{state}/{field}");
            assert_eq!(task["status"], "IN_PROGRESS");
            assert!(task["current_execution_id"].is_null());
            assert_eq!(task["revision"], 2);
            assert_eq!(
                common::one(
                    f.db.connection().unwrap(),
                    "SELECT * FROM executions WHERE id=?1",
                    [&execution]
                )
                .unwrap()
                .unwrap(),
                old
            );
            f.ok("projects:save-task", input);
            assert_eq!(f.task_row(&p, &t), task);
        }
    }
}

#[test]
fn metadata_preserves_evidence_but_blocked_content_change_downgrades_resume_state() {
    let mut f = Fixture::new();
    let p = f.create("A");
    let ph = f.phase(&p, "阶段");
    let t = f.task(&p, None);
    let execution = seed_execution(&mut f, &p, &t, "VERIFIED");
    f.ok("projects:save-task",json!({"request_id":req(),"project_id":p,"id":t,"expected_revision":1,"data":{"title":"任务","phase_id":ph,"priority":2}}));
    let row = f.task_row(&p, &t);
    assert_eq!(row["work_epoch"], 1);
    assert_eq!(row["current_execution_id"], execution);
    assert_eq!(row["status"], "VERIFIED");
    f.state(&p, &t, "BLOCKED", "等待依赖").unwrap();
    let row = f.task_row(&p, &t);
    assert_eq!(row["resume_status"], "VERIFIED");
    f.ok("projects:save-task",json!({"request_id":req(),"project_id":p,"id":t,"expected_revision":row["revision"],"impact_confirmed":true,"data":{"title":"任务","scope":"扩大范围","phase_id":ph,"priority":2}}));
    let row = f.task_row(&p, &t);
    assert_eq!(row["status"], "BLOCKED");
    assert_eq!(row["resume_status"], "IN_PROGRESS");
    assert_eq!(row["block_reason"], "等待依赖");
    assert_eq!(row["work_epoch"], 2);
    assert!(row["current_execution_id"].is_null());
    f.state(&p, &t, "RESUME", "").unwrap();
    assert_eq!(f.task_row(&p, &t)["work_epoch"], 2);
    assert_eq!(f.task_row(&p, &t)["status"], "IN_PROGRESS");
    assert_eq!(f.count("executions"), 1);
}

#[test]
fn blocked_completion_resume_needs_live_evidence_and_explicit_reopen_invalidates_it() {
    let mut f = Fixture::new();
    let p = f.create("A");
    for status in ["IMPLEMENTED", "VERIFIED", "ACCEPTED"] {
        let t = f.task(&p, None);
        let execution = seed_execution(&mut f, &p, &t, status);
        f.state(&p, &t, "BLOCKED", "环境问题").unwrap();
        f.state(&p, &t, "RESUME", "").unwrap();
        let row = f.task_row(&p, &t);
        assert_eq!(row["status"], status);
        assert_eq!(row["work_epoch"], 1);
        assert_eq!(row["current_execution_id"], execution);
        f.state(&p, &t, "BLOCKED", "重新评估").unwrap();
        if status == "ACCEPTED" {
            f.state(&p, &t, "BLOCKED", "仅更新阻塞原因").unwrap();
            let before = f.detail(&p);
            let blocked = f.task_row(&p, &t);
            assert_eq!(blocked["work_epoch"], 1);
            assert_eq!(blocked["resume_status"], "ACCEPTED");
            assert_eq!(blocked["current_execution_id"], execution);
            let receipts = f.count("mutation_requests");
            code(f.state(&p, &t, "IN_PROGRESS", ""), "BUSINESS_RULE");
            let mut command = json!({"request_id":req(),"project_id":p,"task_id":t,"expected_revision":blocked["revision"],"status":"IN_PROGRESS","reopen_confirmed":true,"reopen_reason":" "});
            code(f.call("projects:task-transition", command.clone()), "BUSINESS_RULE");
            assert_eq!(f.detail(&p), before);
            assert_eq!(f.count("mutation_requests"), receipts);
            command["reopen_reason"] = json!("验证范围扩大，重新开发");
            let mut stale = command.clone();
            stale["expected_revision"] = json!(blocked["revision"].as_i64().unwrap() - 1);
            code(f.call("projects:task-transition", stale), "CONFLICT");
            assert_eq!(f.detail(&p), before);
            let result = f.ok("projects:task-transition", command.clone());
            let after = f.detail(&p);
            assert_eq!(after["history"][0]["reason"], "验证范围扩大，重新开发");
            assert_eq!(f.ok("projects:task-transition", command), result);
            assert_eq!(f.detail(&p), after);
        } else {
            f.state(&p, &t, "IN_PROGRESS", "").unwrap();
        }
        let row = f.task_row(&p, &t);
        assert_eq!(row["work_epoch"], 2);
        assert!(row["current_execution_id"].is_null());
    }
    let t = f.task(&p, None);
    f.db.connection().unwrap().execute("UPDATE tasks SET status='BLOCKED',resume_status='VERIFIED',block_reason='legacy' WHERE id=?1",[&t]).unwrap();
    code(f.state(&p, &t, "RESUME", ""), "BUSINESS_RULE");
    assert_eq!(f.task_row(&p, &t)["status"], "BLOCKED");
}

#[test]
fn accepted_task_reopen_keeps_all_saved_evidence_but_clears_live_association() {
    let mut f = Fixture::new();
    let p = f.create("A");
    for status in ["IN_PROGRESS", "PLANNED", "DEFERRED", "CANCELLED"] {
        let t = f.task(&p, None);
        f.state(&p, &t, "IN_PROGRESS", "").unwrap();
        let task = f.task_row(&p, &t);
        let input = json!({"project_id":p,"task_id":t,"expected_revision":task["revision"],"request_id":req(),"execution":{"actor":"试验执行者","outcome":"SUCCESS","summary":"原执行","state":"v1"},"verification":{"method":"TEST","scope":"范围","state":"v1","passed":true,"covers_scope":true,"notes":"原验证"},"acceptance":{"passed":true,"notes":"人工验收原文"}});
        let flow = |fixture: &mut Fixture, channel, input| {
            project_hub_core::lifecycle::dispatch(fixture.db.connection_mut().unwrap(), channel, input).unwrap()
        };
        flow(&mut f, "flow:record", input);
        let key = json!({"project_id":p,"task_id":t});
        let before = flow(&mut f, "flow:detail", key.clone());
        assert_eq!(before["task"]["status"], "ACCEPTED");
        let mut blocked = json!({"project_id":p,"task_id":t,"expected_revision":before["task"]["revision"],"request_id":req(),"status":status,"reopen_reason":"仅有原因仍不确认"});
        code(f.call("projects:task-transition", blocked.clone()), "BUSINESS_RULE");
        assert_eq!(flow(&mut f, "flow:detail", key.clone()), before);
        blocked["reopen_confirmed"] = json!(true);
        f.ok("projects:task-transition", blocked.clone());
        f.ok("projects:task-transition", blocked);
        let after = flow(&mut f, "flow:detail", key);
        assert_eq!(after["task"]["status"], status);
        assert_eq!(after["task"]["work_epoch"], before["task"]["work_epoch"].as_i64().unwrap() + 1);
        assert_eq!(after["task"]["revision"], before["task"]["revision"].as_i64().unwrap() + 1);
        assert_eq!(after["task"]["current_execution_id"], Value::Null);
        for kind in ["executions", "verifications", "acceptances"] {
            assert_eq!(after[kind], before[kind], "{status}/{kind}");
        }
    }
}

#[test]
fn child_payloads_apply_their_own_strict_defaults_and_boundaries() {
    let mut f = Fixture::new();
    let p = f.create("A");
    for (channel, data) in [
        ("projects:save-phase", json!({"name":"阶段","position":-1})),
        (
            "projects:save-phase",
            json!({"name":"阶段","position":100001}),
        ),
        (
            "projects:save-phase",
            json!({"name":"阶段","title":"不支持"}),
        ),
        (
            "projects:save-task",
            json!({"title":"任务","phase_id":"bad"}),
        ),
        (
            "projects:save-task",
            json!({"title":"任务","status":"ACCEPTED"}),
        ),
        (
            "projects:save-task",
            json!({"title":"任务","acceptance":null}),
        ),
        (
            "requirements:save",
            json!({"title":"需求","status":"CONVERTED"}),
        ),
        (
            "requirements:save",
            json!({"title":"需求","category":"🙂".repeat(51)}),
        ),
        ("requirements:save", json!({"title":"需求","priority":null})),
    ] {
        code(
            f.call(
                channel,
                json!({"request_id":req(),"project_id":p,"data":data}),
            ),
            "INVALID_INPUT",
        );
    }
    // Unlike decisions, legacy project/phase/task/requirement creation allows a provided positive revision.
    let r=f.ok("requirements:save",json!({"request_id":req(),"project_id":p,"expected_revision":10.0,"data":{"title":" 需求 ","category":" 类别 "}}))["id"].as_str().unwrap().to_owned();
    f.ok("requirements:save",json!({"request_id":req(),"project_id":p,"id":r,"expected_revision":1,"data":{"title":"修订需求","description":" 描述 ","priority":0}}));
    code(f.call("requirements:save",json!({"request_id":req(),"project_id":p,"id":r,"expected_revision":1,"data":{"title":"过期覆盖"}})),"CONFLICT");
    let d = f.detail(&p);
    assert_eq!(d["requirements"][0]["revision"], 2);
    assert_eq!(d["requirements"][0]["description"], "描述");
    assert_eq!(d["requirements"][0]["category"], "");
    assert_eq!(d["requirements"][0]["priority"], 0);
}

#[test]
fn positional_arrays_are_not_zod_objects() {
    let mut f = Fixture::new();
    code(
        f.call(
            "projects:save",
            json!([req(),null,null,{"name":"unexpected positional command"}]),
        ),
        "INVALID_INPUT",
    );
    code(
        f.call(
            "projects:save",
            json!({"request_id":req(),"data":["array instead of project",null,"","","",[],1]}),
        ),
        "INVALID_INPUT",
    );
    let p = f.create("A");
    code(f.call("projects:detail", json!([p])), "INVALID_INPUT");
    code(
        f.call(
            "projects:save-phase",
            json!({"request_id":req(),"project_id":p,"data":["phase","",0]}),
        ),
        "INVALID_INPUT",
    );
    code(
        f.call(
            "requirements:save",
            json!({"request_id":req(),"project_id":p,"data":["requirement","","",1]}),
        ),
        "INVALID_INPUT",
    );
}
