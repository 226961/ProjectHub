use project_hub_core::{common::new_id, database::{Database, MIGRATIONS, APPLICATION_ID, SCHEMA_VERSION}, plan_exchange, service::Service};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs, path::Path};

struct Fixture {
    dir: tempfile::TempDir,
    service: Service,
    project: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("隔离项目.sqlite");
        let mut service = Service::new(Database::open(&file).unwrap());
        let project = service.dispatch("projects:save", json!({"request_id":new_id(),"data":{"name":"数据交换隔离项目"}})).unwrap()["id"].as_str().unwrap().to_owned();
        Self { dir, service, project }
    }
    fn call(&mut self, channel: &str, input: Value) -> Value { self.service.dispatch(channel,input).unwrap() }
    fn plan(&self) -> String { r#"{"format":"projecthub.plan","format_version":1,"metadata":{},"data":{"phases":[{"name":"计划阶段","goal":"多行\n目标","tasks":[{"title":"中文任务","description":"第一行\n第二行","scope":"范围","non_goals":"不含执行记录","acceptance":"可核对","priority":1}]}],"tasks":[{"title":"未分配任务"}]}}"#.into() }
    fn preview(&mut self, contents: &str) -> Value {
        let markdown=contents.contains("projecthub-plan");
        let path=self.dir.path().join(if markdown {"模板.md"} else {"模板.json"}); fs::write(&path,contents).unwrap();
        let (preview,result)=plan_exchange::pick(self.service.database.connection().unwrap(),json!({"project_id":self.project}),&path).unwrap();
        self.service.plan_preview=Some(preview); result
    }
}

#[test]
fn v9_database_migrates_to_current_and_checks_plan_import_table() {
    let dir=tempfile::tempdir().unwrap(); let file=dir.path().join("v9.sqlite");
    let conn=Connection::open(&file).unwrap();
    for migration in &MIGRATIONS[..9] { conn.execute_batch(migration).unwrap(); }
    conn.pragma_update(None,"user_version",9).unwrap(); conn.pragma_update(None,"application_id",APPLICATION_ID).unwrap(); drop(conn);
    let db=Database::open(&file).unwrap();
    assert_eq!(SCHEMA_VERSION,12);
    assert_eq!(db.connection().unwrap().pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0)).unwrap(),SCHEMA_VERSION);
    db.connection().unwrap().prepare("SELECT content_hash,plan_json,result_json FROM plan_imports").unwrap();
}

#[test]
fn export_formats_are_read_only_and_plan_import_is_idempotent_and_restorable() {
    let mut f=Fixture::new();
    let detail=f.call("projects:detail",json!({"project_id":f.project}));
    let revision=detail["project"]["revision"].as_i64().unwrap();
    let exported=f.call("transfer:export",json!({"project_id":f.project,"purpose":"DATA","format":"JSON"}));
    let bundle:Value=serde_json::from_str(exported["content"].as_str().unwrap()).unwrap();
    assert_eq!(bundle["format"],"projecthub.data"); assert_eq!(bundle["format_version"],1);
    assert!(bundle["metadata"]["excluded"].as_array().unwrap().contains(&json!("external_file_contents")));
    assert_eq!(f.call("transfer:export",json!({"project_id":f.project,"purpose":"SUMMARY","format":"MARKDOWN"}))["purpose"],"SUMMARY");
    let plan=f.call("transfer:export",json!({"project_id":f.project,"purpose":"PLAN","format":"MARKDOWN"}));
    assert!(plan["content"].as_str().unwrap().contains("```projecthub-plan"));
    assert_eq!(f.call("projects:detail",json!({"project_id":f.project}))["project"]["revision"],revision);

    let preview=f.preview(&f.plan()); assert_eq!(preview["task_count"],2);
    let request=new_id(); let input=json!({"project_id":f.project,"request_id":request,"token":preview["token"],"expected_revision":preview["revision"],"confirmed":true});
    let imported=f.call("transfer:import-confirm",input.clone());
    assert_eq!(imported["phase_ids"].as_array().unwrap().len(),1); assert_eq!(imported["task_ids"].as_array().unwrap().len(),2);
    assert_eq!(f.call("transfer:import-confirm",input),imported);
    let duplicate_preview=f.preview(&f.plan()); assert_eq!(duplicate_preview["duplicate"],true);
    let duplicate=f.call("transfer:import-confirm",json!({"project_id":f.project,"request_id":new_id(),"token":duplicate_preview["token"],"expected_revision":duplicate_preview["revision"],"confirmed":true}));
    assert_eq!(duplicate["duplicate"],true);
    assert_eq!(f.call("transfer:import-receipt",json!({"project_id":f.project,"request_id":request})),imported);
    assert_eq!(f.call("projects:detail",json!({"project_id":f.project}))["tasks"].as_array().unwrap().len(),2);
    let data_export=f.call("transfer:export",json!({"project_id":f.project,"purpose":"DATA","format":"JSON"}));
    let data_bundle:Value=serde_json::from_str(data_export["content"].as_str().unwrap()).unwrap();
    assert_eq!(data_bundle["data"]["plan_imports"].as_array().unwrap().len(),1);

    let backup_root=f.dir.path().join("备份");fs::create_dir(&backup_root).unwrap();
    let backup=f.service.data.backup(&mut f.service.database,&backup_root).unwrap();
    let restore=f.service.data.prepare_restore(&mut f.service.database,Path::new(backup["directory"].as_str().unwrap())).unwrap();
    f.service.data.restore(&mut f.service.database,restore["token"].as_str().unwrap()).unwrap();
    f.service.database.close().unwrap();
    f.service=Service::new(Database::open(&f.dir.path().join("隔离项目.sqlite")).unwrap());
    assert_eq!(f.service.database.connection().unwrap().query_row("SELECT count(*) FROM plan_imports WHERE project_id=?1",[&f.project],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(f.service.database.connection().unwrap().query_row("SELECT count(*) FROM mutation_requests WHERE request_id=?1",[&request],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(f.call("transfer:import-receipt",json!({"project_id":f.project,"request_id":request})),imported);
    assert_eq!(f.call("projects:detail",json!({"project_id":f.project}))["tasks"].as_array().unwrap().len(),2);
}

#[test]
fn invalid_template_and_cross_project_record_export_are_rejected() {
    let mut f=Fixture::new();
    for bad in ["{}", r#"{"format":"projecthub.data","format_version":1,"data":{}}"#, r#"{"format":"projecthub.plan","format_version":1,"data":{"phases":[],"tasks":[{"id":"forbidden","title":"非法"}]}}"#] {
        let path=f.dir.path().join("invalid.json");fs::write(&path,bad).unwrap();
        assert!(plan_exchange::pick(f.service.database.connection().unwrap(),json!({"project_id":f.project}),&path).is_err());
    }
    assert!(f.service.dispatch("transfer:export",json!({"project_id":f.project,"purpose":"CONTEXT","format":"JSON","record_id":new_id()})).is_err());
    assert!(f.service.dispatch("transfer:import-confirm",json!({"project_id":f.project,"request_id":new_id(),"token":new_id(),"expected_revision":1,"confirmed":true})).is_err());
    assert!(Path::new(&f.dir.path().join("invalid.json")).exists());
}

#[test]
fn import_conflict_and_mid_transaction_failure_leave_no_partial_rows() {
    let mut f=Fixture::new();
    f.service.database.connection().unwrap().execute_batch("CREATE TRIGGER fail_plan_task AFTER INSERT ON tasks WHEN NEW.title='触发回滚' BEGIN SELECT RAISE(ABORT,'隔离回滚'); END;").unwrap();
    let bad=r#"{"format":"projecthub.plan","format_version":1,"metadata":{},"data":{"phases":[{"name":"不会保留","goal":"回滚","tasks":[{"title":"先插入但必须回滚"},{"title":"触发回滚"}]}],"tasks":[]}}"#;
    let preview=f.preview(bad);
    let request=new_id();
    let input=json!({"project_id":f.project,"request_id":request,"token":preview["token"],"expected_revision":preview["revision"],"confirmed":true});
    let error=f.service.dispatch("transfer:import-confirm",input);
    assert!(error.is_err());
    let detail=f.call("projects:detail",json!({"project_id":f.project}));
    assert_eq!(detail["phases"].as_array().unwrap().len(),0);
    assert_eq!(detail["tasks"].as_array().unwrap().len(),0);
    assert_eq!(detail["project"]["revision"],preview["revision"]);
    assert_eq!(f.service.database.connection().unwrap().query_row("SELECT count(*) FROM plan_imports",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert_eq!(f.service.database.connection().unwrap().query_row("SELECT count(*) FROM mutation_requests WHERE request_id=?1",[&request],|r|r.get::<_,i64>(0)).unwrap(),0);

    f.service.database.connection().unwrap().execute_batch("DROP TRIGGER fail_plan_task;").unwrap();
    let fresh=f.preview(&f.plan());
    let old_revision=fresh["revision"].as_i64().unwrap();
    f.call("projects:save",json!({"request_id":new_id(),"id":f.project,"expected_revision":old_revision,"data":{"name":"修订后的隔离项目"}}));
    let renamed=f.call("projects:detail",json!({"project_id":f.project}));
    assert!(renamed["project"]["revision"].as_i64().unwrap()>old_revision);
    let stale=json!({"project_id":f.project,"request_id":new_id(),"token":fresh["token"],"expected_revision":old_revision,"confirmed":true});
    let stale_error=f.service.dispatch("transfer:import-confirm",stale).unwrap_err();
    assert_eq!(stale_error.code,"CONFLICT");
}

#[test]
fn equivalent_markdown_deduplicates_and_saved_records_export_with_project_scope() {
    let mut f=Fixture::new();
    let json_plan=f.plan();
    let first=f.preview(&json_plan);
    let first_result=f.call("transfer:import-confirm",json!({"project_id":f.project,"request_id":new_id(),"token":first["token"],"expected_revision":first["revision"],"confirmed":true}));
    assert_eq!(first_result["duplicate"],false);
    let markdown=format!("# 计划\n\n```projecthub-plan\n{}\n```\n",json_plan);
    let second_preview=f.preview(&markdown); assert_eq!(second_preview["duplicate"],true);
    let second=f.call("transfer:import-confirm",json!({"project_id":f.project,"request_id":new_id(),"token":second_preview["token"],"expected_revision":second_preview["revision"],"confirmed":true}));
    assert_eq!(second["duplicate"],true);
    assert_eq!(f.call("projects:detail",json!({"project_id":f.project}))["tasks"].as_array().unwrap().len(),2);

    let revision=f.call("projects:detail",json!({"project_id":f.project}))["project"]["revision"].as_i64().unwrap();
    f.call("context:save",json!({"project_id":f.project,"request_id":new_id(),"expected_revision":revision,"draft":{"body":"# 上下文\n\n第一行\n第二行\n[本节内容已省略]","generated_at":"2026-11-20T00:00:00.000Z","source_refs":[format!("project:{}",f.project),"docs/交付.md"],"source_revision":revision}}));
    let closeout=f.call("closeout:draft",json!({"project_id":f.project,"phase_id":null}));
    f.call("closeout:save",json!({"project_id":f.project,"request_id":new_id(),"source_revision":closeout["source_revision"],"phase_id":null,"excluded_task_ids":[],"scope_notes":"本次隔离范围","delivery_version":"0.4.0","delivery_commit":"隔离候选","delivery_form":"候选包","references":"docs/交付.md","unverified":"真实项目未验收","follow_up":"继续人工验收","close_as_complete":false,"confirmed":true}));
    for (purpose,record_id) in [("CONTEXT",Some(f.call("context:list",json!({"project_id":f.project}))[0]["id"].as_str().unwrap().to_owned())),("CLOSEOUT",Some(f.call("closeout:list",json!({"project_id":f.project}))[0]["id"].as_str().unwrap().to_owned()))] {
        for format in ["JSON","MARKDOWN"] {
            let record_id=record_id.as_deref().unwrap();
            let mut input=json!({"project_id":f.project,"purpose":purpose,"format":format});input["record_id"]=json!(record_id);
            let output=f.call("transfer:export",input);assert_eq!(output["purpose"],purpose);assert!(!output["content"].as_str().unwrap().is_empty());
            if format=="MARKDOWN" {
                let list=if purpose=="CONTEXT" {"context:list"} else {"closeout:list"};
                let rows=f.call(list,json!({"project_id":f.project}));
                let row=rows.as_array().unwrap().iter().find(|row|row["id"].as_str()==Some(record_id)).unwrap();
                let body=row["body"].as_str().unwrap();
                let content=output["content"].as_str().unwrap();
                let omitted=if purpose=="CONTEXT" {r#"["正文包含省略说明"]"#} else {"[]"};
                assert!(content.starts_with(&format!("<!-- projecthub.{} v1 |",purpose.to_lowercase())));
                assert!(content.contains(&format!("project_id: {} | record_id: {} | omitted: {} -->",f.project,record_id,omitted)));
                assert!(content.contains(&format!("schema_version: {SCHEMA_VERSION}")));
                assert!(content.contains("generated_at:"));
                assert!(content.contains(&format!("source_revision: {}",row["source_revision"])));
                assert!(content.ends_with(&format!("\n\n{body}")));
            }
        }
    }
    let other=f.call("projects:save",json!({"request_id":new_id(),"data":{"name":"其他项目"}}));
    let context_id=f.call("context:list",json!({"project_id":f.project}))[0]["id"].as_str().unwrap().to_owned();
    assert!(f.service.dispatch("transfer:export",json!({"project_id":other["id"],"purpose":"CONTEXT","format":"JSON","record_id":context_id})).is_err());
}

#[test]
fn plan_import_rejects_position_overflow_in_preview() {
    let mut f = Fixture::new();
    let max_phase = f.call("projects:save-phase", json!({
        "project_id": f.project,
        "request_id": new_id(),
        "data": { "name": "边界阶段", "goal": "验证位置上限", "position": 100000 }
    }));
    assert!(max_phase["id"].as_str().is_some());

    let plan_file = f.dir.path().join("overflow-plan.json");
    std::fs::write(&plan_file, json!({
        "format": "projecthub.plan",
        "format_version": 1,
        "data": {
            "phases": [{ "name": "超限导入阶段", "goal": "不应通过预览", "tasks": [] }],
            "tasks": []
        }
    }).to_string()).unwrap();

    let Err(err) = plan_exchange::pick(
        f.service.database.connection().unwrap(),
        json!({ "project_id": f.project }),
        &plan_file,
    ) else {
        panic!("expected position overflow error");
    };
    assert!(err.to_string().contains("100000"), "unexpected error: {err}");
}
