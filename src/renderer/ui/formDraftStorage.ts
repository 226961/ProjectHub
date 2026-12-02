/** 草稿只保存可编辑输入；业务修订、提交状态和设备库身份另行记录，不保存授权或自动执行动作。 */
export interface DraftSubmission {requestId:string;fingerprint:string}
export interface LocalFormDraft<T=unknown> {
 version:1
 updatedAt:number
 reference:string
 values:T
 submission?:DraftSubmission
}
export const DRAFT_PREFIX='projecthub.form-draft.v1:'
export const MAX_DRAFT_LENGTH=1_000_000

/** 数据库绝对路径参与隔离，防止同一 WebView 来源下不同根目录和运行模式串草稿。 */
export function formDraftKey(databasePath:string,scope:readonly string[]):string {
 return DRAFT_PREFIX+JSON.stringify([databasePath.replaceAll('\\','/').toLowerCase(),...scope])
}

/** 稳定键无草稿时，只读查找同库同表单最新修订的旧键；沿用原键恢复，不迁移或覆盖其他草稿。 */
export function findRevisionDraftKey(storage:Storage,key:string):string {
 if(storage.getItem(key)!==null)return key
 const prefix=key.slice(0,-1)+','
 let found=key,latest=0
 for(let index=0;index<storage.length;index++){
  const candidate=storage.key(index)
  if(!candidate?.startsWith(prefix))continue
  const suffix=candidate.slice(prefix.length)
  if(!/^"[1-9]\d*"\]$/.test(suffix))continue
  const revision=Number(suffix.slice(1,-2))
  if(revision>latest){found=candidate;latest=revision}
 }
 return found
}

/** 用当前表单的输入形状检查本地缓存，允许未填完的文本，不把缓存当作业务校验或可信对象。 */
function matchesShape(value:unknown,template:unknown):boolean {
 // 可选关联字段和检索排名允许未选择(null)；值本身仍限制为短文本或有限数字。
 if(template===null)return value===null||typeof value==='string'&&value.length<=150_000||typeof value==='number'&&Number.isFinite(value)
 if(typeof template==='string')return value===null||typeof value==='string'&&value.length<=150_000
 if(typeof template==='boolean')return typeof value==='boolean'
 if(typeof template==='number')return typeof value==='number'&&Number.isFinite(value)
 if(Array.isArray(template)){
  if(!Array.isArray(value)||value.length>200)return false
  if(template.length===0)return value.every(item=>typeof item==='string'&&item.length<=1000)
  return value.every(item=>matchesShape(item,template[0]))
 }
 if(typeof template!=='object'||!template||typeof value!=='object'||!value||Array.isArray(value))return false
 const expected=Object.keys(template),actual=Object.keys(value)
 if(expected.length===0)return actual.length===0
 return expected.length===actual.length&&expected.every(key=>Object.hasOwn(value,key)&&matchesShape((value as Record<string,unknown>)[key],(template as Record<string,unknown>)[key]))
}

/** 拒绝损坏、过大或旧结构缓存，原文留在本地，交给用户明确丢弃；不会因此阻止业务数据读取。 */
export function parseFormDraft<T>(raw:string,template:T):LocalFormDraft<T> {
 if(raw.length>MAX_DRAFT_LENGTH)throw new Error('本地草稿过大，无法安全恢复。')
 let draft:LocalFormDraft<T>
 try{draft=JSON.parse(raw) as LocalFormDraft<T>}catch{throw new Error('本地草稿已损坏，无法自动恢复。')}
 if(!draft||draft.version!==1||!Number.isFinite(draft.updatedAt)||typeof draft.reference!=='string'||!matchesShape(draft.values,template))throw new Error('本地草稿格式已变化，无法自动恢复。')
 if(draft.submission&&(!/^[0-9a-f-]{36}$/i.test(draft.submission.requestId)||typeof draft.submission.fingerprint!=='string'))throw new Error('本地草稿的提交标识无效，无法自动恢复。')
 return draft
}

/** 只改动读取后仍未被其他窗口更新的同一份草稿；容量、权限和并发错误由界面明确提示。 */
export function updateFormDraft(storage:Storage,key:string,expected:string|null,next:string|null):void {
 if(storage.getItem(key)!==expected)throw new Error('这份草稿已在其他窗口更新，已暂停覆盖。请保留当前输入并重新打开核对。')
 if(next!==null&&next.length>MAX_DRAFT_LENGTH)throw new Error('草稿超过本地保存上限，请先复制保留。')
 if(next===null)storage.removeItem(key)
 else storage.setItem(key,next)
}
