import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const execFileAsync=promisify(execFile)

/** 确认目标 CLI 明确支持 live 库保护；只运行无数据库访问的能力查询，失败即拒绝。 */
export async function assertCliSafety(cliBin, execute=execFileAsync) {
 try {
  const {stdout}=await execute(cliBin,['--cli-safety-version'],{windowsHide:true,timeout:5000,maxBuffer:4096})
  if(stdout.trim()!=='projecthub-cli-live-safety-v1')throw new Error('能力标识不匹配')
 } catch {
  throw new Error('所选 CLI 不支持正式库安全保护，已拒绝执行；请重新构建候选 CLI，勿直接运行旧版本访问正式库。')
 }
}
