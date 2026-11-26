// 桌面冒烟、代验收脚本与正式版升级共用的版本断言、驱动自动探测和页面填表辅助。
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'

const execFileAsync = promisify(execFile)

/** 根据 appVersion 和显式 scenario 返回预期 schema；当前默认场景需严格匹配 v10。 */
export function expectedSmokeSchemaVersion(appVersion, scenario) {
  if (scenario === 'b4') return 5
  if (scenario === 'v03') return 6
  if (scenario === 'batch-c') return 9
  if (['batch-d', 'm1', 'm2', 'm3', 'm4'].includes(scenario)) return 10
  const [major, minor] = appVersion.split('.').map(Number)
  return major >= 1 || minor >= 4 ? 10 : minor >= 3 ? 6 : 5
}

/** 读取本机已安装的 Microsoft Edge WebView2 运行时版本号；不可用时返回 null。 */
export async function detectWebView2Version() {
  if (process.platform !== 'win32') return null
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}','HKCU:\\Software\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty pv",
      ],
      { windowsHide: true, timeout: 5000 },
    )
    const version = stdout.trim()
    return /^\d+\.\d+\.\d+\.\d+$/.test(version) ? version : null
  } catch {
    return null
  }
}

/**
 * 自动定位 msedgedriver.exe：
 * 1. 显式环境变量 PROJECT_HUB_EDGE_DRIVER；
 * 2. 当前仓库与相邻原仓库 artifacts/tmp/tauri/tools 下匹配本机 WebView2 主版本的 edge-* 目录；
 * 3. PATH 中的 msedgedriver.exe。
 */
export async function resolveEdgeDriver(root) {
  if (process.env.PROJECT_HUB_EDGE_DRIVER) {
    return resolve(process.env.PROJECT_HUB_EDGE_DRIVER)
  }
  const webviewVersion = await detectWebView2Version()
  const major = webviewVersion?.split('.')[0]
  const toolRoots = [
    join(root, 'artifacts/tmp/tauri/tools'),
    resolve(root, '../ProjectHub/artifacts/tmp/tauri/tools'),
  ]
  const candidates = []
  for (const toolsDir of toolRoots) {
    if (!existsSync(toolsDir)) continue
    if (webviewVersion) {
      const exact = join(toolsDir, `edge-${webviewVersion}/msedgedriver.exe`)
      if (existsSync(exact)) return exact
    }
    try {
      for (const entry of await readdir(toolsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('edge-')) continue
        const driver = join(toolsDir, entry.name, 'msedgedriver.exe')
        if (!existsSync(driver)) continue
        const ver = entry.name.slice('edge-'.length)
        candidates.push({ driver, ver, sameMajor: Boolean(major && ver.startsWith(`${major}.`)) })
      }
    } catch {
      // 忽略单个工具目录读取异常，继续尝试其他来源。
    }
  }
  const preferred = candidates.find(c => c.sameMajor) ?? candidates.sort((a, b) => b.ver.localeCompare(a.ver))[0]
  if (preferred) return preferred.driver
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where.exe', ['msedgedriver.exe'], { windowsHide: true, timeout: 3000 })
      const found = stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean)
      if (found && existsSync(found)) return found
    } catch {
      // PATH 中未安装时给出明确错误。
    }
  }
  throw new Error(
    `未找到匹配的 msedgedriver.exe${webviewVersion ? `（本机 WebView2 ${webviewVersion}）` : ''}。请设置 PROJECT_HUB_EDGE_DRIVER 或放入 artifacts/tmp/tauri/tools/edge-${webviewVersion ?? '<版本>'}/msedgedriver.exe。`,
  )
}

/** 自动定位 tauri-driver.exe（优先当前仓库 tools/bin，其次相邻目录与 PATH）。 */
export async function resolveTauriDriver(root) {
  const localCandidates = [
    join(root, 'artifacts/tmp/tauri/tools/bin/tauri-driver.exe'),
    resolve(root, '../ProjectHub/artifacts/tmp/tauri/tools/bin/tauri-driver.exe'),
  ]
  for (const candidate of localCandidates) {
    if (existsSync(candidate)) return candidate
  }
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where.exe', ['tauri-driver.exe'], { windowsHide: true, timeout: 3000 })
      const found = stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean)
      if (found && existsSync(found)) return found
    } catch {
      // 未找到时回落到清晰报错。
    }
  }
  throw new Error('未找到 tauri-driver.exe，请放入 artifacts/tmp/tauri/tools/bin/tauri-driver.exe 或加入 PATH。')
}

// 填表必须用原生 value setter 并派发 input 事件，React 受控输入才会收到变更；
// WebDriver 的 /value 接口是逐键追加写入，容易在输入框里留下多余字符并被报成“通过”。
export async function fillLabelInPage(execute, label, text) {
  const ok = await execute(
    `const cands=[...document.querySelectorAll("label")];
     let l=cands.find(x=>[...x.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join("").trim()===arguments[0])
       ||cands.find(x=>x.textContent.trim()===arguments[0])
       ||cands.find(x=>x.textContent.includes(arguments[0]));
     const el=l?.querySelector("input,textarea");
     if(!el)return false;
     const proto=el.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
     Object.getOwnPropertyDescriptor(proto,"value").set.call(el,arguments[1]);
     el.dispatchEvent(new Event("input",{bubbles:true}));
     return true`,
    [label, text],
  )
  if (!ok) throw new Error('缺少字段: ' + label)
}
