use crate::{common as c, error::{AppError,AppResult}, projects};
use rusqlite::{params,Connection};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{fs::File,io::Read,path::Path,time::{Duration,Instant}};

pub(crate) const MAX_PLAN_BYTES: u64 = 8 * 1024 * 1024;
const MAX_PHASES: usize = 100;
const MAX_TASKS: usize = 500;
const FENCE: &str = "```projecthub-plan";
const OPERATION: &str = "plan.import";

/// 模板只描述未来计划，不允许附带已有对象标识或状态。
#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan { phases: Vec<Phase>, tasks: Vec<Task> }

#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
struct Phase { name: String, #[serde(default)] goal: String, tasks: Vec<Task> }

#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
struct Task {
    title: String,
    #[serde(default)] description: String,
    #[serde(default)] scope: String,
    #[serde(default)] non_goals: String,
    #[serde(default)] acceptance: String,
    #[serde(default = "default_priority")] priority: i64,
}
/// 模板省略优先级时，与手工创建任务统一使用中优先级。
fn default_priority() -> i64 { 1 }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    format: String,
    format_version: u32,
    data: Value,
    #[serde(default,rename="metadata")] _metadata: Option<Value>,
}

/// 规范化换行和首尾空白，再复用业务长度规则；保留字段内部布局。
fn field(text: &mut String, min: usize, max: usize) -> AppResult<()> {
    *text = text.replace("\r\n","\n").replace('\r',"\n");
    if text.contains('\0') { return Err(AppError::invalid("计划字段不能包含空字符。")); }
    c::text(text,min,max)
}

impl Plan {
    /// 校验阶段和任务数量、字段及优先级，返回本次新增任务数。
    fn validate(&mut self) -> AppResult<usize> {
        let count = self.tasks.len() + self.phases.iter().map(|p|p.tasks.len()).sum::<usize>();
        if self.phases.len()>MAX_PHASES || count>MAX_TASKS {
            return Err(AppError::invalid("每份计划最多 100 个阶段、500 项任务。"));
        }
        for phase in &mut self.phases {
            field(&mut phase.name,1,100)?;
            field(&mut phase.goal,0,10000)?;
        }
        for task in self.tasks.iter_mut().chain(self.phases.iter_mut().flat_map(|p|&mut p.tasks)) {
            field(&mut task.title,1,150)?;
            for text in [&mut task.description,&mut task.scope,&mut task.non_goals,&mut task.acceptance] { field(text,0,10000)?; }
            if !(0..=2).contains(&task.priority) { return Err(AppError::invalid("任务优先级须为 0、1 或 2。")); }
        }
        Ok(count)
    }
}

/// 从 JSON 或固定 Markdown 围栏解析同一个对象；不执行链接、脚本或任意 Markdown。
fn parse(text: &str, markdown: bool) -> AppResult<(Plan,usize)> {
    let text=text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut source=String::new();
    let text=if markdown {
        let mut blocks=0;
        let mut open=false;
        for line in text.lines() {
            if !open && line==FENCE { blocks+=1;open=true; }
            else if open && line=="```" {open=false;}
            else if open {source.push_str(line);source.push('\n');}
        }
        if blocks!=1 || open {return Err(AppError::invalid("Markdown 须有唯一且完整的 projecthub-plan 围栏。"));}
        &source
    } else {text};
    let raw:Value=serde_json::from_str(text)?;
    let envelope:Envelope=c::object(raw)?;
    if envelope.format!="projecthub.plan" || envelope.format_version!=1 {
        return Err(AppError::invalid("不支持的计划标识或版本；项目数据快照不能作为计划导入。"));
    }
    // 直接从文本反序列化，避免 JSON 重复键被 Value 静默合并。
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct StrictEnvelope { #[serde(rename="format")] _format:String, #[serde(rename="format_version")] _version:u32, data:Plan, #[serde(default,rename="metadata")] _metadata:Option<Value> }
    if !envelope.data.is_object() { return Err(AppError::invalid("计划数据必须为对象。")); }
    let mut plan=serde_json::from_str::<StrictEnvelope>(text)?.data;
    let count=plan.validate()?;
    if count==0 && plan.phases.is_empty() {
        return Err(AppError::invalid("导入计划不能为空。"));
    }
    Ok((plan,count))
}

/// 投影可移植的阶段与任务字段，不带原状态、对象 ID 或证据。
pub(crate) fn export_data(conn: &Connection, project: &str) -> AppResult<Value> {
    let phases=c::all(conn,"SELECT id,name,goal FROM project_phases WHERE project_id=?1 ORDER BY position,rowid LIMIT 101",[project])?;
    let tasks=c::all(conn,"SELECT phase_id,title,description,scope,non_goals,acceptance,priority FROM tasks WHERE project_id=?1 ORDER BY rowid LIMIT 501",[project])?;
    if phases.len()>MAX_PHASES || tasks.len()>MAX_TASKS {
        return Err(AppError::invalid("项目超过计划模板的阶段或任务数量上限。"));
    }
    let mut plan=Plan{phases:Vec::new(),tasks:Vec::new()};
    for phase in &phases {
        let subset=tasks.iter().filter(|t|t["phase_id"]==phase["id"]).map(task_fields).collect::<AppResult<_>>()?;
        plan.phases.push(Phase{name:phase["name"].as_str().unwrap_or_default().into(),goal:phase["goal"].as_str().unwrap_or_default().into(),tasks:subset});
    }
    for task in &tasks {
        if task["phase_id"].is_null() {plan.tasks.push(task_fields(task)?);}
    }
    plan.validate()?;
    Ok(serde_json::to_value(plan)?)
}

/// 取模板字段，不把数据库的 phase_id 带入可移植任务。
fn task_fields(task:&Value)->AppResult<Task> {
    let object=task.as_object().ok_or_else(||AppError::storage("任务记录格式不正确。"))?;
    Ok(Task {
        title: object.get("title").and_then(Value::as_str).unwrap_or_default().to_owned(),
        description: object.get("description").and_then(Value::as_str).unwrap_or_default().to_owned(),
        scope: object.get("scope").and_then(Value::as_str).unwrap_or_default().to_owned(),
        non_goals: object.get("non_goals").and_then(Value::as_str).unwrap_or_default().to_owned(),
        acceptance: object.get("acceptance").and_then(Value::as_str).unwrap_or_default().to_owned(),
        priority: object.get("priority").and_then(Value::as_i64).unwrap_or(1),
    })
}

/// 将同一 JSON 计划包放入固定 Markdown 围栏，保留 Unicode 和多行字段。
pub(crate) fn markdown(payload:&str)->String {
    format!("# ProjectHub 计划模板\n\n保留格式标识和版本。以下 JSON 只描述要新增的计划，不包含任务状态或证据。\n\n{FENCE}\n{payload}\n```\n")
}

/// 单一待确认计划存在内存，重选会替换；不把预览或输入文件写入数据库。
pub struct Preview { token:String, project_id:String, revision:i64, plan:Plan, hash:String, expires:Instant }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectKey { project_id:String }

#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm { project_id:String, token:String, request_id:String, expected_revision:i64, confirmed:bool }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt { project_id:String, request_id:String }

/// 仅从已原生选中的常规文件读取限长 UTF-8；读取失败不生成预览。
pub fn pick(conn:&Connection,input:Value,target:&Path)->AppResult<(Preview,Value)> {
    let key:ProjectKey=c::object(input)?;
    c::id(&key.project_id)?;
    let file=File::open(target)?;
    if !file.metadata()?.is_file() {return Err(AppError::invalid("请选择常规计划文件。"));}
    let mut bytes=Vec::new();
    file.take(MAX_PLAN_BYTES+1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PLAN_BYTES {return Err(AppError::invalid("计划文件不能超过 8 MiB。"));}
    let ext=target.extension().and_then(|v|v.to_str()).unwrap_or_default();
    let is_markdown=ext.eq_ignore_ascii_case("md");
    if !is_markdown && !ext.eq_ignore_ascii_case("json") {return Err(AppError::invalid("请选择 .md 或 .json 计划模板。"));}
    let text=std::str::from_utf8(&bytes).map_err(|_|AppError::invalid("计划文件必须使用 UTF-8 编码。"))?;
    preview(conn,key.project_id,text,is_markdown,target.file_name().and_then(|v|v.to_str()).unwrap_or("计划文件"))
}

/// 读取目标当前修订与历史散列，返回只读预览和冻结后的确认依据。
fn preview(conn:&Connection,project_id:String,text:&str,is_markdown:bool,filename:&str)->AppResult<(Preview,Value)> {
    let (plan,count)=parse(text,is_markdown)?;
    let hash=format!("{:x}",Sha256::digest(serde_json::to_vec(&plan)?));
    let project=c::project(conn,&project_id)?;
    let duplicate=existing(conn,&project_id,&hash)?.is_some();
    if !duplicate && !plan.phases.is_empty() {
        let next_pos=next_phase_position(conn,&project_id)?;
        let last_pos=next_pos.saturating_add(plan.phases.len() as i64 - 1);
        if last_pos>100000 {
            return Err(AppError::invalid("当前项目阶段顺序已接近上限 100000，无法继续追加导入新阶段。"));
        }
    }
    let mut warnings=Vec::new();
    if duplicate {warnings.push("该项目已导入同一计划，不会重复创建。");}
    if project["status"]=="ARCHIVED" {warnings.push("目标已归档；导入不恢复项目、不改变主线或历史摘要。");}
    if project["status"]=="PAUSED" {warnings.push("目标已暂停；导入不恢复项目或开始任务。");}
    let title_match:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id=?1 AND title IN (SELECT value FROM json_each(?2)))",params![project_id,serde_json::to_string(&plan.tasks.iter().chain(plan.phases.iter().flat_map(|p|&p.tasks)).map(|t|&t.title).collect::<Vec<_>>())?],|r|r.get(0))?;
    if title_match && !duplicate {warnings.push("存在同名任务；确认后只新增，不会合并或覆盖。");}
    let token=c::new_id();
    let result=json!({"token":token,"project_id":project_id,"project_name":project["name"],"project_status":project["status"],"revision":project["revision"],"filename":filename,"content_hash":hash,"duplicate":duplicate,"task_count":count,"plan":plan,"warnings":warnings});
    Ok((Preview{token,project_id,revision:project["revision"].as_i64().unwrap_or_default(),plan,hash,expires:Instant::now()+Duration::from_secs(900)},result))
}

/// 计算导入计划追加阶段时的起始顺序，确保预览与确认规则一致。
fn next_phase_position(conn:&Connection,project_id:&str)->AppResult<i64> {
    Ok(conn.query_row("SELECT coalesce(max(position),-1)+1 FROM project_phases WHERE project_id=?1",[project_id],|row|row.get(0))?)
}

/// 查找同项目同内容的历史，而不是跨项目或按任务名称去重。
fn existing(conn:&Connection,project:&str,hash:&str)->AppResult<Option<Value>> {
    c::one(conn,"SELECT result_json FROM plan_imports WHERE project_id=?1 AND content_hash=?2",params![project,hash])?.map(|row|serde_json::from_str(row["result_json"].as_str().unwrap_or_default()).map_err(|_|AppError::storage("计划导入记录损坏。"))).transpose()
}

/// 用预览修订、令牌和原请求事务性确认；任何阶段或任务失败时全部回滚。
pub fn confirm(conn:&mut Connection, pending:Option<&Preview>, raw:Value)->AppResult<Value> {
    let input:Confirm=c::object(raw)?;
    for id in [&input.project_id,&input.request_id,&input.token] {c::id(id)?;}
    c::positive(input.expected_revision)?;
    if !input.confirmed {return Err(AppError::invalid("请先明确确认计划预览。"));}
    let normalized=serde_json::to_value(&input)?;
    c::command(conn,OPERATION,&normalized,|tx|{
        let preview=pending.filter(|p|p.token==input.token && p.project_id==input.project_id && Instant::now()<p.expires).ok_or_else(||AppError::new("CONFLICT","计划预览已失效，请重新选择文件并核对。"))?;
        c::revision(preview.revision,Some(input.expected_revision))?;
        let project=c::project(tx,&input.project_id)?;
        c::revision(project["revision"].as_i64().unwrap_or_default(),Some(preview.revision))?;
        if let Some(mut result)=existing(tx,&input.project_id,&preview.hash)? {result["duplicate"]=json!(true);return Ok(result);}
        let mut position=next_phase_position(tx,&input.project_id)?;
        let (mut phases,mut tasks)=(Vec::new(),Vec::new());
        for phase in &preview.plan.phases {
            let id=projects::create_plan_phase(tx,&input.project_id,json!({"name":phase.name,"goal":phase.goal,"position":position}),&input.request_id)?;
            position+=1;
            for task in &phase.tasks {tasks.push(insert_task(tx,&input,task,Some(&id))?);}
            phases.push(id);
        }
        for task in &preview.plan.tasks {tasks.push(insert_task(tx,&input,task,None)?);}
        if tasks.is_empty() {c::touch(tx,&input.project_id)?;}
        let id=c::new_id();
        let result=json!({"id":id,"project_id":input.project_id,"phase_ids":phases,"task_ids":tasks,"duplicate":false});
        tx.execute("INSERT INTO plan_imports(id,project_id,content_hash,plan_json,result_json,request_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![id,input.project_id,preview.hash,serde_json::to_string(&preview.plan)?,result.to_string(),input.request_id,c::now()])?;
        Ok(result)
    })
}

/// 通过原有任务创建路径落库，保存新阶段归属。
fn insert_task(conn:&Connection,input:&Confirm,task:&Task,phase:Option<&str>)->AppResult<String> {
    let mut data=serde_json::to_value(task)?;
    data["phase_id"]=json!(phase);
    projects::create_plan_task(conn,&input.project_id,data,&input.request_id)
}

/// 只按项目和原请求标识获取已有回执，不执行新的导入。
pub fn receipt(conn:&Connection,raw:Value)->AppResult<Value> {
    let input:Receipt=c::object(raw)?;
    c::id(&input.project_id)?;
    c::id(&input.request_id)?;
    let row=c::one(conn,"SELECT result FROM mutation_requests WHERE operation=?1 AND request_id=?2 AND json_extract(payload,'$.project_id')=?3",params![OPERATION,input.request_id,input.project_id])?.ok_or_else(||AppError::new("NOT_FOUND","未找到此计划导入的保存回执。"))?;
    serde_json::from_str(row["result"].as_str().unwrap_or_default()).map_err(|_|AppError::storage("计划导入回执损坏。"))
}
