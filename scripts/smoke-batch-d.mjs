import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

// 批次 D 使用真实 Tauri IPC、原生文件对话框与唯一隔离数据目录。
export async function batchDScenario({api,unwrap,execute,until,clickText,checkLabel,selectValue,closeSession,launch,nativeDialog,directory,report}) {
  const call=async(namespace,method,input)=>unwrap(await api(namespace,method,input))
  const project=await call('projects','saveProject',{request_id:randomUUID(),data:{name:'批次 D 原生隔离项目'}})
  await clickText('nav[aria-label="主导航"] button','项目总览')
  await until(()=>execute('return Array.from(document.querySelectorAll("aside button")).some(x=>x.textContent.trim()===arguments[0]&&!x.disabled)',['批次 D 原生隔离项目']))
  await clickText('aside button','批次 D 原生隔离项目')
  await clickText('nav[aria-label="项目导航"] button','资料与 Git')

  const exportPath=join(directory,'原生数据导出.json')
  const exported=await nativeDialog('transfer','export',{project_id:project.id,purpose:'DATA',format:'JSON'},'导出项目数据','choose',exportPath)
  assert.equal(exported,true)
  const bundle=JSON.parse(await readFile(exportPath,'utf8'))
  assert.equal(bundle.format,'projecthub.data');assert.equal(bundle.metadata.project_id,project.id)

  const planPath=join(directory,'原生计划模板.json')
  await writeFile(planPath,JSON.stringify({format:'projecthub.plan',format_version:1,metadata:{},data:{phases:[{name:'桌面导入阶段',goal:'原生预览与确认',tasks:[{title:'隔离计划任务',description:'第一行\n第二行',scope:'仅计划',non_goals:'不登记执行',acceptance:'状态保持 PLANNED',priority:1}]}],tasks:[]}},null,2),'utf8')
  await clickText('button','选择计划模板')
  await nativeDialog(null,null,null,'选择 ProjectHub 计划模板','choose',planPath,true)
  await until(()=>execute('return document.querySelector("[aria-label=计划导入预览]")?.innerText.includes("隔离计划任务")'))
  const preview=await execute('return document.querySelector("[aria-label=计划导入预览]")?.innerText')
  assert.ok(preview.includes('隔离计划任务'))
  await checkLabel('确认只新增上述阶段及计划中任务')
  await clickText('button','确认导入计划')
  await until(()=>execute('return Array.from(document.querySelectorAll("[role=status]")).some(x=>x.textContent.includes("已新增 1 个阶段、1 项计划中任务"))'))
  const detail=await call('projects','detail',{project_id:project.id})
  assert.equal(detail.tasks.length,1);assert.equal(detail.tasks[0].status,'PLANNED');assert.equal(detail.project.current_phase_id,null);assert.equal(detail.project.focus_task_id,null)
  report.checks.push('Native JSON export and fixed-template selection, preview and explicit import preserve planned-only state')
  await closeSession();await launch()
  const reread=await call('projects','detail',{project_id:project.id})
  assert.equal(reread.tasks[0].title,'隔离计划任务');assert.equal(reread.tasks[0].status,'PLANNED')
  report.checks.push('Imported plan survives isolated Tauri database restart and native export is valid JSON')
}
