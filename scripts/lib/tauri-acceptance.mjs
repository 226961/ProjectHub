// 桌面冒烟与代验收脚本共用的版本断言和页面操作。
/** 根据 appVersion 和显式 scenario 返回预期 schema；当前默认场景需严格匹配 v10。 */
export function expectedSmokeSchemaVersion(appVersion, scenario) {
  if (scenario === 'b4') return 5
  if (scenario === 'v03') return 6
  if (scenario === 'batch-c') return 9
  if (['batch-d', 'm1', 'm2', 'm3', 'm4'].includes(scenario)) return 10
  const [major, minor] = appVersion.split('.').map(Number)
  return major >= 1 || minor >= 4 ? 10 : minor >= 3 ? 6 : 5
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
