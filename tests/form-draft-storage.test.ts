import {describe,expect,it} from 'vitest'
import {DRAFT_PREFIX,MAX_DRAFT_LENGTH,formDraftKey,parseFormDraft,updateFormDraft} from '../src/renderer/ui/formDraftStorage'

/** 最小内存 Storage，只实现草稿读写用到的接口。 */
function memoryStorage(){
 const map=new Map<string,string>()
 return {getItem:(key:string)=>map.get(key)??null,setItem:(key:string,value:string)=>{map.set(key,value)},removeItem:(key:string)=>{map.delete(key)},map} as unknown as Storage&{map:Map<string,string>}
}
const template={title:'',phase_id:null as string|null,priority:1,done:false,tags:[] as string[]}
const record=(values:unknown,extra:object={})=>JSON.stringify({version:1,updatedAt:1,reference:'null',values,...extra})

describe('form draft storage',()=>{
 it('isolates drafts by database path and scope, ignoring slash style and case',()=>{
  const a=formDraftKey('D:\\Data\\ProjectHub.sqlite',['p1','task','new'])
  expect(a.startsWith(DRAFT_PREFIX)).toBe(true)
  expect(formDraftKey('d:/data/projecthub.sqlite',['p1','task','new'])).toBe(a)
  expect(formDraftKey('D:/dev/projecthub.sqlite',['p1','task','new'])).not.toBe(a)
  expect(formDraftKey('D:/Data/ProjectHub.sqlite',['p2','task','new'])).not.toBe(a)
 })
 it('accepts unfinished input and optional ids switching between null and a value',()=>{
  const values={title:'半句',phase_id:'phase-1',priority:2,done:true,tags:['a']}
  expect(parseFormDraft(record(values),template).values).toEqual(values)
  expect(parseFormDraft(record({...values,phase_id:null}),{...template,phase_id:'x'}).values.phase_id).toBeNull()
 })
 it('rejects corrupt, oversized, changed-shape and invalid submission drafts',()=>{
  expect(()=>parseFormDraft('{',template)).toThrow('已损坏')
  expect(()=>parseFormDraft('x'.repeat(MAX_DRAFT_LENGTH+1),template)).toThrow('过大')
  expect(()=>parseFormDraft(record({title:''}),template)).toThrow('格式已变化')
  expect(()=>parseFormDraft(record({...template,priority:'1'}),template)).toThrow('格式已变化')
  expect(()=>parseFormDraft(record({...template,extra:''}),template)).toThrow('格式已变化')
  expect(()=>parseFormDraft(JSON.stringify({version:2,updatedAt:1,reference:'',values:template}),template)).toThrow('格式已变化')
  expect(()=>parseFormDraft(record(template,{submission:{requestId:'bad',fingerprint:''}}),template)).toThrow('提交标识无效')
  const requestId='123e4567-e89b-12d3-a456-426614174000'
  expect(parseFormDraft(record(template,{submission:{requestId,fingerprint:'{}'}}),template).submission?.requestId).toBe(requestId)
 })
 it('writes only over the copy it read and refuses oversized writes',()=>{
  const storage=memoryStorage()
  updateFormDraft(storage,'k',null,'one')
  expect(()=>updateFormDraft(storage,'k',null,'two')).toThrow('其他窗口')
  expect(storage.getItem('k')).toBe('one')
  expect(()=>updateFormDraft(storage,'k','one','x'.repeat(MAX_DRAFT_LENGTH+1))).toThrow('上限')
  updateFormDraft(storage,'k','one',null)
  expect(storage.getItem('k')).toBeNull()
 })
})
