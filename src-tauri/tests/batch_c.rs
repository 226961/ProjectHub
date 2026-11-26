use project_hub_core::{common::{new_id, now}, database::{Database, APPLICATION_ID, MIGRATIONS, SCHEMA_VERSION}, service::Service};
use rusqlite::{params, Connection};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}};

struct Fixture {
    tmp: tempfile::TempDir,
    file: PathBuf,
    svc: Service,
    p: String,
    t: String,
    ph: String,
    req: String,
    old: String,
}

impl Fixture {
    /// 建立真实的 v7 隔离库，保留一条已转换需求和其关联，启动时走正常迁移。
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("隔离.sqlite");
        let conn = Connection::open(&file).unwrap();
        conn.pragma_update(None,"foreign_keys",true).unwrap();
        for sql in &MIGRATIONS[..7] { conn.execute_batch(sql).unwrap(); }
        conn.pragma_update(None,"user_version",7).unwrap();
        conn.pragma_update(None,"application_id",APPLICATION_ID).unwrap();
        let (p,t,ph,req,old) = (new_id(),new_id(),new_id(),new_id(),new_id());
        conn.execute("INSERT INTO projects(id,name,directory,created_at,updated_at) VALUES(?1,'隔离项目',?2,?3,?3)",params![p,tmp.path().to_str().unwrap(),now()]).unwrap();
        conn.execute("INSERT INTO project_phases(id,project_id,name,goal,created_at,updated_at) VALUES(?1,?2,'阶段甲','保留目标',?3,?3)",params![ph,p,now()]).unwrap();
        conn.execute("INSERT INTO tasks(id,project_id,phase_id,title,status,scope,created_at,updated_at) VALUES(?1,?2,?3,'首个任务','IN_PROGRESS','全部范围',?4,?4)",params![t,p,ph,"2020-01-01T00:00:00.000Z"]).unwrap();
        conn.execute("UPDATE projects SET current_phase_id=?1,focus_task_id=?2 WHERE id=?3",params![ph,t,p]).unwrap();
        conn.execute("INSERT INTO requirements(id,project_id,title,status,converted_task_id,created_at,updated_at) VALUES(?1,?2,'已转旧需求','CONVERTED',?3,?4,?4)",params![old,p,t,now()]).unwrap();
        conn.execute("INSERT INTO requirements(id,project_id,title,created_at,updated_at) VALUES(?1,?2,'长期待办',?3,?3)",params![req,p,"2020-01-01T00:00:00.000Z"]).unwrap();
        conn.close().unwrap();
        let svc = Service::new(Database::open(&file).unwrap());
        Self { tmp,file,svc,p,t,ph,req,old }
    }
    /// 调用实际业务服务，失败时保留通道和错误。
    fn call(&mut self, channel:&str, input:Value) -> Value {
        self.svc.dispatch(channel,input).unwrap_or_else(|e|panic!("{channel}: {e}"))
    }
    /// 获取当前任务证据及覆盖摘要。
    fn flow(&mut self) -> Value { self.call("flow:detail",json!({"project_id":self.p,"task_id":self.t})) }
    /// 获取项目规则提醒和入口列表。
    fn supervision(&mut self) -> Value { self.call("supervision:detail",json!({"project_id":self.p})) }
    /// 用当前任务修订登记真实执行、验证或验收。
    fn record(&mut self, execution:Value, verification:Value, acceptance:Value) -> Value {
        let task=self.flow()["task"].clone();
        let create=execution.is_object();
        self.call("flow:record",json!({"project_id":self.p,"task_id":self.t,"request_id":new_id(),"expected_revision":task["revision"],"execution_id":if create {Value::Null}else{task["current_execution_id"].clone()},"execution":execution,"verification":verification,"acceptance":acceptance}))
    }
    /// 获取阶段或项目的最新收尾草稿。
    fn draft(&mut self, phase:Value) -> Value { self.call("closeout:draft",json!({"project_id":self.p,"phase_id":phase})) }
}

/// 构建与执行状态一致的验证，可显式解决此前的失败。
fn proof(passed:bool, full:bool, resolves:Value) -> Value {
    json!({"method":"TEST","scope":"全部范围","command":"cargo test","state":"v9","passed":passed,"covers_scope":full,"notes":"隔离证据","references":"报告.txt","resolves":resolves})
}

/// 生成测试用人工结项确认，调用者按需设置范围或结论。
fn decision(draft:&Value) -> Value {
    json!({"project_id":draft["project_id"],"phase_id":draft["phase_id"],"source_revision":draft["source_revision"],"request_id":new_id(),"excluded_task_ids":[],"scope_notes":"本次约定范围","delivery_version":"v9","delivery_commit":"abc123","delivery_form":"候选，未上传","references":"交付报告.md\n校验单.txt","unverified":"未做真实机器验证","follow_up":"下次补交付","close_as_complete":true,"confirmed":true})
}

/// 判断监督结果是否包含指定规则。
fn has(items:&Value, code:&str) -> bool { items["reminders"].as_array().unwrap().iter().any(|v|v["code"]==code) }

#[test]
fn handled_migration_history_reminders_and_paths() {
    let mut f=Fixture::new();
    let initial=f.supervision();
    assert!(has(&initial,"TASK_STALE")&&has(&initial,"REQUIREMENT_STALE"));
    assert!(!has(&initial,"NO_MAINLINE")&&!has(&initial,"NO_FOCUS"));
    let command=json!({"project_id":f.p,"requirement_id":f.req,"expected_revision":1,"request_id":new_id(),"status":"HANDLED","reason":"资料已完善"});
    let mut empty=command.clone();empty["reason"]=json!("  ");
    assert!(f.svc.dispatch("requirements:transition",empty).is_err());
    let saved=f.call("requirements:transition",command.clone());
    assert_eq!(f.call("requirements:transition",command.clone()),saved);
    let mut conflict=command.clone();conflict["request_id"]=json!(new_id());
    assert!(f.svc.dispatch("requirements:transition",conflict).is_err());
    let mut converted=command.clone();converted["request_id"]=json!(new_id());converted["requirement_id"]=json!(f.old);
    assert!(f.svc.dispatch("requirements:transition",converted).is_err());
    assert!(!has(&f.supervision(),"REQUIREMENT_STALE"));
    let detail=f.call("projects:detail",json!({"project_id":f.p}));
    assert!(detail["requirements"].as_array().unwrap().iter().any(|r|r["id"]==f.old&&r["converted_task_id"]==f.t));
    assert_eq!(detail["history"].as_array().unwrap().iter().filter(|r|r["action"]=="requirement.status"&&r["reason"]=="资料已完善").count(),1);
    assert_eq!(f.call("projects:list",Value::Null)[0]["new_requirement_count"],0);
    assert!(f.draft(Value::Null)["pending_requirements"].as_array().unwrap().is_empty());
    assert!(!f.call("context:draft",json!({"project_id":f.p}))["body"].as_str().unwrap().contains("长期待办"));
    assert!(f.svc.dispatch("requirements:convert",json!({"project_id":f.p,"requirement_id":f.req,"expected_revision":2,"request_id":new_id(),"data":{"title":"不应建立的任务"}})).is_err());
    f.call("requirements:transition",json!({"project_id":f.p,"requirement_id":f.req,"expected_revision":2,"request_id":new_id(),"status":"NEW"}));
    assert_eq!(f.draft(Value::Null)["pending_requirements"][0]["id"],f.req);
    assert!(f.call("context:draft",json!({"project_id":f.p}))["body"].as_str().unwrap().contains("长期待办"));

    fs::write(f.tmp.path().join("入口.txt"),"测试").unwrap();
    let path=f.call("supervision:path-save",json!({"project_id":f.p,"request_id":new_id(),"label":"入口","path":"入口.txt"}));
    let check=json!({"project_id":f.p,"id":path["id"]});
    assert_eq!(f.call("supervision:path-check",check.clone())["status"],"PRESENT");
    let root=f.tmp.path().join("不同目录");fs::create_dir(&root).unwrap();
    f.svc.database.connection().unwrap().execute("UPDATE projects SET directory=?1,status='PAUSED' WHERE id=?2",params![root.to_str().unwrap(),f.p]).unwrap();
    assert_eq!(f.call("supervision:path-check",check.clone())["status"],"MISSING");
    assert!(!has(&f.supervision(),"TASK_STALE"));
    f.svc.database.connection().unwrap().execute("UPDATE projects SET directory=NULL WHERE id=?1",[&f.p]).unwrap();
    assert_eq!(f.call("supervision:path-check",check)["status"],"UNKNOWN");
    assert_eq!(f.supervision()["paths"][0]["path"],"入口.txt");
    for path in ["https://invalid.test/x", "../outside", "//share/test"] {
        assert!(f.svc.dispatch("supervision:path-save",json!({"project_id":f.p,"request_id":new_id(),"label":"错误","path":path})).is_err());
    }
}

#[test]
fn coverage_and_closeout_preserve_the_point_in_time() {
    let mut f=Fixture::new();
    let phase=json!(f.ph);
    let initial=decision(&f.draft(phase.clone()));
    let preview=f.call("closeout:preview",initial.clone());
    assert_eq!(preview["outcome"],"INCOMPLETE");
    let mut unconfirmed=initial.clone();unconfirmed["confirmed"]=json!(false);
    assert!(f.svc.dispatch("closeout:save",unconfirmed).is_err());
    let first=f.call("closeout:save",initial.clone());
    assert_eq!(f.call("closeout:save",initial),first);
    let listed=f.call("closeout:list",json!({"project_id":f.p}));
    assert_eq!(listed[0]["body"],preview["body"]);
    let stale=decision(&f.draft(phase.clone()));
    f.record(json!({"actor":"Agent","outcome":"FAILED","summary":"失败","state":"v9"}),Value::Null,Value::Null);
    assert!(has(&f.supervision(),"EXECUTION_UNRESOLVED"));
    f.record(json!({"actor":"Agent","outcome":"SUCCESS","summary":"已实现","state":"v9"}),proof(true,false,json!([])),Value::Null);
    assert!(!has(&f.supervision(),"EXECUTION_UNRESOLVED"));
    assert!(has(&f.supervision(),"NO_VALID_VERIFICATION"));
    assert_eq!(f.flow()["coverage"]["ready"],false);
    let failed=f.record(Value::Null,proof(false,false,json!([])),Value::Null);
    f.record(Value::Null,proof(true,true,json!([])),Value::Null);
    assert_eq!(f.flow()["coverage"]["ready"],false);
    assert_eq!(f.flow()["coverage"]["unresolved_failure_ids"],json!([failed["verification_id"]]));
    f.record(Value::Null,proof(true,false,json!([failed["verification_id"]])),Value::Null);
    assert_eq!(f.flow()["coverage"]["ready"],true);
    assert!(has(&f.supervision(),"PENDING_ACCEPTANCE"));
    f.record(Value::Null,Value::Null,json!({"passed":true,"notes":"人工验收通过"}));
    assert!(!has(&f.supervision(),"PENDING_ACCEPTANCE"));
    assert!(f.svc.dispatch("closeout:save",stale).is_err());
    let latest=decision(&f.draft(phase));
    let second=f.call("closeout:save",latest);
    assert_eq!(second["outcome"],"COMPLETE");
    assert_eq!(f.call("projects:detail",json!({"project_id":f.p}))["project"]["status"],"ACTIVE");
    let snapshots=f.call("closeout:list",json!({"project_id":f.p}));
    assert_eq!(snapshots[0]["previous_id"],first["id"]);
    assert_eq!(snapshots[1],listed[0]);
    assert!(f.svc.database.connection().unwrap().execute("UPDATE closeout_records SET body='改写'",[]).is_err());

    f.call("requirements:transition",json!({"project_id":f.p,"requirement_id":f.req,"request_id":new_id(),"expected_revision":1,"status":"HANDLED","reason":"已答复"}));
    let backups=f.tmp.path().join("备份");fs::create_dir(&backups).unwrap();
    let backup=f.svc.data.backup(&mut f.svc.database,&backups).unwrap();
    assert_eq!(backup["manifest"]["schema_version"],SCHEMA_VERSION);
    assert!(backup["manifest"]["references"].as_array().unwrap().contains(&json!("交付报告.md\n校验单.txt")));
    let preview=f.svc.data.prepare_restore(&mut f.svc.database,Path::new(backup["directory"].as_str().unwrap())).unwrap();
    f.svc.data.restore(&mut f.svc.database,preview["token"].as_str().unwrap()).unwrap();
    f.svc.database.close().unwrap();f.svc=Service::new(Database::open(&f.file).unwrap());
    assert_eq!(f.call("closeout:list",json!({"project_id":f.p})),snapshots);
    let detail=f.call("projects:detail",json!({"project_id":f.p}));
    assert!(detail["requirements"].as_array().unwrap().iter().any(|r|r["status"]=="HANDLED"&&r["id"]==f.req));
    assert!(f.draft(Value::Null)["pending_requirements"].as_array().unwrap().is_empty());
}
