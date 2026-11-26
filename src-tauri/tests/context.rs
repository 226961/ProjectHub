use project_hub_core::{
    common as c, context, database::MIGRATIONS, decisions, error::AppResult, memory, projects,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn req() -> String {
    c::new_id()
}
struct Fixture {
    conn: Connection,
    p: String,
    t: String,
    phase: String,
}
impl Fixture {
    fn new() -> Self {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", true).unwrap();
        for sql in MIGRATIONS {
            conn.execute_batch(sql).unwrap();
        }
        let p=projects::dispatch(&mut conn,"projects:save",json!({"request_id":req(),"data":{"name":"恢复项目","goal":"可靠恢复工作","tech_stack":"Rust / SQLite"}})).unwrap()["id"].as_str().unwrap().to_owned();
        let phase = projects::dispatch(
            &mut conn,
            "projects:save-phase",
            json!({"request_id":req(),"project_id":p,"data":{"name":"V0.3","goal":"记忆与恢复"}}),
        )
        .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let t=projects::dispatch(&mut conn,"projects:save-task",json!({"request_id":req(),"project_id":p,"data":{"title":"关注任务","phase_id":phase,"description":"补齐恢复视图","acceptance":"可追溯且不误判"}})).unwrap()["id"].as_str().unwrap().to_owned();
        conn.execute(
            "UPDATE projects SET current_phase_id=?1,focus_task_id=?2 WHERE id=?3",
            params![phase, t, p],
        )
        .unwrap();
        Self { conn, p, t, phase }
    }
    fn call(&mut self, channel: &str, input: Value) -> AppResult<Value> {
        context::dispatch(&mut self.conn, channel, input)
    }
    fn draft(&mut self) -> Value {
        self.call("context:draft", json!({"project_id":self.p}))
            .unwrap()
    }
    fn project(&self) -> Value {
        c::project(&self.conn, &self.p).unwrap()
    }
    fn save(&mut self, draft: Value) -> Value {
        self.call("context:save",json!({"request_id":req(),"project_id":self.p,"expected_revision":draft["source_revision"],"draft":draft})).unwrap()
    }
    fn count(&self, table: &str) -> i64 {
        self.conn
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
    fn execution(&self, epoch: i64, summary: &str) -> String {
        let id = req();
        self.conn.execute("INSERT INTO executions VALUES(?1,?2,?3,?4,'Codex','SUCCESS',?5,'state-v1',NULL,?6)",params![id,self.p,self.t,epoch,summary,c::now()]).unwrap();
        id
    }
    fn proof(&self, execution: &str, passed: bool, covers: bool, scope: &str) -> String {
        let id = req();
        self.conn.execute("INSERT INTO verifications VALUES(?1,?2,'TEST',?3,'cargo test','state-v1',?4,?5,'独立验证说明',' 原始证据引用 ',?6)",params![id,execution,scope,passed,covers,c::now()]).unwrap();
        id
    }
}
fn code(result: AppResult<Value>, expected: &str) {
    assert_eq!(result.unwrap_err().code, expected);
}

#[test]
fn draft_aggregates_authoritative_mainline_memory_decisions_issues_and_sessions_without_touch() {
    let mut f = Fixture::new();
    memory::dispatch(&mut f.conn,"memory:save",json!({"request_id":req(),"project_id":f.p,"data":{"constraints":"只读正式库","key_directories":"src-tauri/src","run_entry":"npm run tauri dev","data_location":"隔离测试库","next_step":"先核对用户指定任务"}})).unwrap();
    let issue=memory::dispatch(&mut f.conn,"memory:issue-save",json!({"request_id":req(),"project_id":f.p,"data":{"title":"未确认运行环境","details":"仍需用户核对"}})).unwrap();
    memory::dispatch(
        &mut f.conn,
        "memory:issue-save",
        json!({"request_id":req(),"project_id":f.p,"data":{"title":"已解决噪声","resolved":true}}),
    )
    .unwrap();
    let session=memory::dispatch(&mut f.conn,"memory:session-save",json!({"request_id":req(),"project_id":f.p,"data":{"title":"手动恢复会话","agent":"Codex","summary":"已定位主线","reference":"  原引用\r\n第二行  ","task_id":f.t}})).unwrap();
    let decision=decisions::dispatch(&mut f.conn,"decisions:save",json!({"request_id":req(),"project_id":f.p,"data":{"title":"保持轻量","conclusion":"复用现有 SQLite","rationale":"便于维护"}})).unwrap();
    let before = f.project();
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    for text in [
        "可靠恢复工作",
        "Rust / SQLite",
        "V0.3",
        "关注任务",
        "计划中",
        "只读正式库",
        "src-tauri/src",
        "隔离测试库",
        "未确认运行环境",
        "手动恢复会话",
        "  原引用\r\n第二行  ",
        "复用现有 SQLite",
        "用户记录",
        "先核对用户指定任务",
        "未确认信息",
    ] {
        assert!(body.contains(text), "缺少 {text}: {body}");
    }
    assert!(!body.contains("已解决噪声"));
    let refs = draft["source_refs"].as_array().unwrap();
    for (kind, id) in [
        ("project", f.p.as_str()),
        ("phase", f.phase.as_str()),
        ("task", f.t.as_str()),
        ("memory", f.p.as_str()),
        ("issue", issue["id"].as_str().unwrap()),
        ("session", session["id"].as_str().unwrap()),
        ("decision", decision["id"].as_str().unwrap()),
    ] {
        assert!(
            refs.contains(&json!(format!("{kind}:{id}"))),
            "缺少来源 {kind}:{id}"
        );
    }
    assert_eq!(draft["source_revision"], before["revision"]);
    assert_eq!(draft.as_object().unwrap().len(), 4);
    chrono::DateTime::parse_from_rfc3339(draft["generated_at"].as_str().unwrap()).unwrap();
    assert_eq!(f.project(), before);
    assert_eq!(f.count("context_snapshots"), 0);
}

#[test]
fn old_success_and_partial_or_failed_proofs_never_claim_current_completion() {
    let mut f = Fixture::new();
    let old = f.execution(1, "旧轮次成功");
    f.proof(&old, true, true, "旧范围通过");
    f.conn.execute("UPDATE tasks SET work_epoch=2,current_execution_id=NULL,status='IN_PROGRESS' WHERE id=?1",[&f.t]).unwrap();
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.contains("旧轮次成功"));
    assert!(body.contains("历史执行"));
    assert!(body.contains("本轮尚无有效通过记录"));
    assert!(!body.contains("已验收完成"));
    let current = f.execution(2, "本轮实现");
    f.conn
        .execute(
            "UPDATE tasks SET current_execution_id=?1,status='IMPLEMENTED' WHERE id=?2",
            params![current, f.t],
        )
        .unwrap();
    f.proof(&current, true, false, "部分范围");
    assert!(f.draft()["body"]
        .as_str()
        .unwrap()
        .contains("本轮尚无有效通过记录"));
    let failed = f.proof(&current, false, true, "未解决失败");
    let passed = f.proof(&current, true, true, "完整范围");
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.contains("未解决验证失败"));
    assert!(body.contains("本轮尚无有效通过记录"));
    f.conn
        .execute(
            "INSERT INTO verification_resolutions VALUES(?1,?2)",
            params![failed, passed],
        )
        .unwrap();
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.contains("本轮有效通过记录"));
    assert!(body.contains("完整范围"));
    assert!(body.contains(" 原始证据引用 "));
    assert!(draft["source_refs"]
        .as_array()
        .unwrap()
        .contains(&json!(format!("verification:{passed}"))));
}

#[test]
fn rule_suggestion_is_explicit_and_missing_information_is_visible() {
    let mut f = Fixture::new();
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.contains("规则建议"));
    assert!(body.contains("关注任务"));
    assert!(body.contains("未记录运行入口"));
    f.conn.execute("UPDATE tasks SET status='BLOCKED',block_reason='等待用户核对',resume_status='IN_PROGRESS' WHERE id=?1",[&f.t]).unwrap();
    assert!(f.draft()["body"].as_str().unwrap().contains("等待用户核对"));
    f.conn
        .execute(
            "UPDATE projects SET current_phase_id=NULL,focus_task_id=NULL WHERE id=?1",
            [&f.p],
        )
        .unwrap();
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.contains("未设置当前阶段"));
    assert!(body.contains("未设置关注任务"));
    assert!(body.contains("规则建议"));
}

#[test]
fn confirmed_draft_is_saved_verbatim_immutable_decoded_and_idempotent() {
    let mut f = Fixture::new();
    let mut draft = f.draft();
    draft["body"] = json!("  # 用户确认正文\r\n保留空白和原文\n  ");
    draft["generated_at"] = json!("2026-11-12T08:09:10.123+08:00");
    draft["source_refs"] = json!([format!("project:{}", f.p), "外部手工来源"]);
    let before = f.project();
    let input = json!({"request_id":req(),"project_id":f.p,"expected_revision":draft["source_revision"],"draft":draft});
    let saved = f.call("context:save", input.clone()).unwrap();
    let touched = f.project();
    assert_eq!(
        touched["revision"].as_i64().unwrap(),
        before["revision"].as_i64().unwrap() + 1
    );
    assert_eq!(f.call("context:save", input.clone()).unwrap(), saved);
    assert_eq!(f.project(), touched);
    let key = json!({"project_id":f.p,"snapshot_id":saved["id"]});
    let original = context::snapshot(&f.conn, key.clone()).unwrap();
    for field in ["body", "generated_at", "source_refs", "source_revision"] {
        assert_eq!(original[field], draft[field]);
    }
    assert!(original["source_refs"].is_array());
    assert_eq!(original.as_object().unwrap().len(), 7);
    let mut changed = input;
    changed["draft"]["body"] = json!("另一正文");
    code(f.call("context:save", changed), "CONFLICT");
    memory::dispatch(
        &mut f.conn,
        "memory:save",
        json!({"request_id":req(),"project_id":f.p,"data":{"next_step":"后续变化"}}),
    )
    .unwrap();
    let new_draft = f.draft();
    f.save(new_draft);
    assert_eq!(f.call("context:detail", key.clone()).unwrap(), original);
    assert_eq!(context::snapshot(&f.conn, key).unwrap(), original);
    let project = f.project();
    let list = f.call("context:list", json!({"project_id":f.p})).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert_eq!(list[1], original);
    assert_eq!(f.project(), project);
    let log = c::one(
        &f.conn,
        "SELECT * FROM activity_logs WHERE entity_type='context' AND entity_id=?1",
        [saved["id"].as_str().unwrap()],
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(log["after_json"].as_str().unwrap()).unwrap(),
        original
    );
}

#[test]
fn stale_draft_and_expected_revision_mismatch_leave_no_snapshot_or_receipt() {
    let mut f = Fixture::new();
    let draft = f.draft();
    let receipts = f.count("mutation_requests");
    code(f.call("context:save",json!({"request_id":req(),"project_id":f.p,"expected_revision":draft["source_revision"].as_i64().unwrap()+1,"draft":draft})),"CONFLICT");
    assert_eq!(f.count("mutation_requests"), receipts);
    memory::dispatch(
        &mut f.conn,
        "memory:issue-save",
        json!({"request_id":req(),"project_id":f.p,"data":{"title":"新信息"}}),
    )
    .unwrap();
    let before = f.project();
    code(f.call("context:save",json!({"request_id":req(),"project_id":f.p,"expected_revision":draft["source_revision"],"draft":draft})),"CONFLICT");
    code(f.call("context:save",json!({"request_id":req(),"project_id":f.p,"expected_revision":before["revision"],"draft":draft})),"CONFLICT");
    assert_eq!(f.project(), before);
    assert_eq!(f.count("context_snapshots"), 0);
}

#[test]
fn context_strict_inputs_reject_nested_arrays_bad_dates_and_utf16_overflow() {
    let mut f = Fixture::new();
    let draft = f.draft();
    let base = json!({"request_id":req(),"project_id":f.p,"expected_revision":draft["source_revision"],"draft":draft});
    for (field, value) in [
        ("body", json!("")),
        ("body", json!("🙂".repeat(75001))),
        ("generated_at", json!("2026-02-30T08:00:00Z")),
        ("generated_at", json!("2026-11-12T08:00:00")),
        ("generated_at", json!("2026-11-12 08:00:00Z")),
        ("source_refs", json!([1])),
        ("source_refs", json!(["🙂".repeat(501)])),
        ("source_refs", json!(vec!["x"; 1001])),
        ("source_revision", json!(0)),
        ("source_revision", json!(1.2)),
        ("extra", Value::Null),
    ] {
        let mut input = base.clone();
        input["draft"][field] = value;
        code(f.call("context:save", input), "INVALID_INPUT");
    }
    for (field, value) in [
        ("draft", json!([])),
        ("draft", Value::Null),
        ("expected_revision", json!(0)),
        ("expected_revision", json!(9007199254740992_i64)),
        ("extra", json!(true)),
    ] {
        let mut input = base.clone();
        input[field] = value;
        code(f.call("context:save", input), "INVALID_INPUT");
    }
    for channel in ["context:draft", "context:list"] {
        code(
            f.call(channel, json!({"project_id":f.p,"extra":0})),
            "INVALID_INPUT",
        );
        code(f.call(channel, json!({"project_id":req()})), "NOT_FOUND");
    }
    code(
        context::snapshot(
            &f.conn,
            json!({"project_id":f.p,"snapshot_id":req(),"extra":true}),
        ),
        "INVALID_INPUT",
    );
    assert_eq!(f.count("context_snapshots"), 0);
}

#[test]
fn foreign_snapshot_and_invalid_saved_sources_return_explicit_errors() {
    let mut f = Fixture::new();
    let draft = f.draft();
    let saved = f.save(draft);
    let other = projects::dispatch(
        &mut f.conn,
        "projects:save",
        json!({"request_id":req(),"data":{"name":"其他项目"}}),
    )
    .unwrap()["id"]
        .clone();
    code(
        context::snapshot(
            &f.conn,
            json!({"project_id":other,"snapshot_id":saved["id"]}),
        ),
        "NOT_FOUND",
    );
    assert!(f
        .call("context:list", json!({"project_id":other}))
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    f.conn
        .execute(
            "UPDATE context_snapshots SET source_refs='{}' WHERE id=?1",
            [saved["id"].as_str().unwrap()],
        )
        .unwrap();
    code(
        context::snapshot(&f.conn, json!({"project_id":f.p,"snapshot_id":saved["id"]})),
        "STORAGE_ERROR",
    );
}

#[test]
fn failed_context_audit_rolls_back_touch_snapshot_and_receipt_then_retry_succeeds() {
    let mut f = Fixture::new();
    let draft = f.draft();
    let before = f.project();
    let receipts = f.count("mutation_requests");
    let input = json!({"request_id":req(),"project_id":f.p,"expected_revision":draft["source_revision"],"draft":draft});
    f.conn.execute_batch("CREATE TRIGGER fail_context_history BEFORE INSERT ON activity_logs WHEN NEW.entity_type='context' BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    code(f.call("context:save", input.clone()), "STORAGE_ERROR");
    assert_eq!(f.project(), before);
    assert_eq!(f.count("context_snapshots"), 0);
    assert_eq!(f.count("mutation_requests"), receipts);
    f.conn
        .execute_batch("DROP TRIGGER fail_context_history")
        .unwrap();
    f.call("context:save", input).unwrap();
    assert_eq!(f.count("context_snapshots"), 1);
}

#[test]
fn snapshots_survive_file_restart_with_original_source_arrays() {
    let mut f = Fixture::new();
    let draft = f.draft();
    let saved = f.save(draft);
    let key = json!({"project_id":f.p,"snapshot_id":saved["id"]});
    let original = context::snapshot(&f.conn, key.clone()).unwrap();
    let root =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../artifacts/tmp/tauri/context");
    std::fs::create_dir_all(&root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let path = dir.path().join("context.sqlite");
    let mut dest = Connection::open(&path).unwrap();
    rusqlite::backup::Backup::new(&f.conn, &mut dest)
        .unwrap()
        .run_to_completion(100, std::time::Duration::from_millis(1), None)
        .unwrap();
    drop(dest);
    f.conn = Connection::open(&path).unwrap();
    assert_eq!(context::snapshot(&f.conn, key).unwrap(), original);
}

#[test]
fn review_save_checks_project_and_every_internal_source_without_rejecting_free_text() {
    let mut f = Fixture::new();
    let other = projects::dispatch(
        &mut f.conn,
        "projects:save",
        json!({"request_id":req(),"data":{"name":"外项目"}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let phase = projects::dispatch(
        &mut f.conn,
        "projects:save-phase",
        json!({"request_id":req(),"project_id":other,"data":{"name":"外阶段"}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let task = projects::dispatch(
        &mut f.conn,
        "projects:save-task",
        json!({"request_id":req(),"project_id":other,"data":{"title":"外任务","phase_id":phase}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    memory::dispatch(
        &mut f.conn,
        "memory:save",
        json!({"request_id":req(),"project_id":other,"data":{}}),
    )
    .unwrap();
    let issue = memory::dispatch(
        &mut f.conn,
        "memory:issue-save",
        json!({"request_id":req(),"project_id":other,"data":{"title":"外问题"}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let session = memory::dispatch(
        &mut f.conn,
        "memory:session-save",
        json!({"request_id":req(),"project_id":other,"data":{"title":"外会话"}}),
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let decision=decisions::dispatch(&mut f.conn,"decisions:save",json!({"request_id":req(),"project_id":other,"data":{"title":"外决策","conclusion":"结论","rationale":"理由"}})).unwrap()["id"].as_str().unwrap().to_owned();
    let execution = req();
    let verification = req();
    let acceptance = req();
    let snapshot = req();
    f.conn
        .execute(
            "INSERT INTO executions VALUES(?1,?2,?3,1,'Codex','SUCCESS','外执行','外状态',NULL,?4)",
            params![execution, other, task, c::now()],
        )
        .unwrap();
    f.conn.execute("INSERT INTO verifications VALUES(?1,?2,'TEST','范围','命令','外状态',1,1,'说明','引用',?3)",params![verification,execution,c::now()]).unwrap();
    f.conn
        .execute(
            "INSERT INTO acceptances VALUES(?1,?2,1,'外验收',?3,?4)",
            params![
                acceptance,
                execution,
                json!([verification]).to_string(),
                c::now()
            ],
        )
        .unwrap();
    f.conn
        .execute(
            "INSERT INTO handoff_snapshots VALUES(?1,?2,?3,'A-v1','外快照',?4)",
            params![snapshot, other, task, c::now()],
        )
        .unwrap();
    let activity = c::one(
        &f.conn,
        "SELECT id FROM activity_logs WHERE project_id=?1 LIMIT 1",
        [&other],
    )
    .unwrap()
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let original = f.draft();
    let revision = original["source_revision"].as_i64().unwrap();
    f.conn
        .execute(
            "UPDATE projects SET revision=?1 WHERE id=?2",
            params![revision, other],
        )
        .unwrap();
    code(f.call("context:save",json!({"request_id":req(),"project_id":other,"expected_revision":revision,"draft":original})),"BUSINESS_RULE");
    let before = f.project();
    let receipts = f.count("mutation_requests");
    let foreign = [
        ("project", other.clone()),
        ("task", task),
        ("phase", phase),
        ("memory", other.clone()),
        ("memory-revision", format!("{other}:1")),
        ("activity", activity),
        ("execution", execution),
        ("verification", verification),
        ("acceptance", acceptance),
        ("decision", decision.clone()),
        ("decision-revision", format!("{decision}:1")),
        ("session", session),
        ("issue", issue),
        ("snapshot", snapshot),
    ];
    for (kind, id) in foreign {
        let mut draft = original.clone();
        draft["source_refs"] = json!([format!("project:{}", f.p), format!("{kind}:{id}")]);
        code(f.call("context:save",json!({"request_id":req(),"project_id":f.p,"expected_revision":revision,"draft":draft})),"BUSINESS_RULE");
        let missing = if kind.ends_with("-revision") {
            format!("{}:1", req())
        } else {
            req()
        };
        draft["source_refs"] = json!([format!("project:{}", f.p), format!("{kind}:{missing}")]);
        code(f.call("context:save",json!({"request_id":req(),"project_id":f.p,"expected_revision":revision,"draft":draft})),"BUSINESS_RULE");
    }
    let mut no_project = original.clone();
    no_project["source_refs"] = json!(["手工来源说明"]);
    code(f.call("context:save",json!({"request_id":req(),"project_id":f.p,"expected_revision":revision,"draft":no_project})),"BUSINESS_RULE");
    assert_eq!(f.count("context_snapshots"), 0);
    assert_eq!(f.count("mutation_requests"), receipts);
    assert_eq!(f.project(), before);
    let mut valid = original;
    valid["source_refs"].as_array_mut().unwrap().extend([
        json!("https://example.com/讨论?text=$(原文)"),
        json!("说明:用户粘贴的自由文本"),
    ]);
    f.save(valid);
}

#[test]
fn review_large_draft_keeps_mainline_next_step_and_traceable_bounded_summaries() {
    let mut f = Fixture::new();
    memory::dispatch(
        &mut f.conn,
        "memory:save",
        json!({"request_id":req(),"project_id":f.p,"data":{"next_step":"用户下一步必须保留"}}),
    )
    .unwrap();
    let mut ids = Vec::new();
    for n in 0..8 {
        let id=memory::dispatch(&mut f.conn,"memory:session-save",json!({"request_id":req(),"project_id":f.p,"data":{"title":format!("长会话{n}"),"summary":"摘".repeat(10000),"reference":"🙂".repeat(5000)}})).unwrap()["id"].as_str().unwrap().to_owned();
        ids.push(id);
        decisions::dispatch(&mut f.conn,"decisions:save",json!({"request_id":req(),"project_id":f.p,"data":{"title":format!("长决策{n}"),"conclusion":"结".repeat(10000),"rationale":"理".repeat(10000),"alternatives":"备".repeat(10000),"impact":"影".repeat(10000)}})).unwrap();
    }
    let before = f.project();
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.encode_utf16().count() <= 150000);
    assert!(body.contains("关注任务"));
    assert!(body.contains("用户下一步必须保留"));
    assert!(body.contains("省略"));
    let sources = draft["source_refs"].as_array().unwrap();
    assert!(sources.len() <= 1000);
    for id in &ids {
        assert!(
            sources.contains(&json!(format!("session:{id}"))),
            "省略内容仍需可追溯"
        );
    }
    assert_eq!(f.project(), before);
    f.save(draft);
    // Many valid short rows must not exhaust the source array or hide the user's next step.
    for n in 0..1001 {
        f.conn
            .execute(
                "INSERT INTO session_indexes VALUES(?1,?2,?3,'','短摘要','引用',NULL,NULL,1,?4,?4)",
                params![req(), f.p, format!("批量会话{n}"), c::now()],
            )
            .unwrap();
    }
    let draft = f.draft();
    let body = draft["body"].as_str().unwrap();
    assert!(body.encode_utf16().count() <= 150000);
    assert!(body.contains("用户下一步必须保留"));
    assert!(body.contains("省略"));
    assert!(body.contains(&format!("project:{}", f.p)));
    assert!(draft["source_refs"].as_array().unwrap().len() <= 1000);
    f.save(draft);
}
