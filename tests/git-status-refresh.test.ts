import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {formatGitCheckedAt, startGitStatusRefresh, type GitReadState} from '../src/renderer/projects/gitStatusRefresh'
import type {GitStatus} from '../src/shared/data'

const clean: GitStatus = {kind:'OK', branch:'main', commit:'abc1234', dirty:false, message:'Git 只读状态已刷新', checked_at:'2026-11-11T06:00:00.000Z'}
const changed: GitStatus = {...clean, dirty:true, commit:'def5678'}
function pending<T>() {
 let resolve!: (value:T)=>void, reject!: (reason:Error)=>void
 const promise = new Promise<T>((ok, fail)=>{resolve=ok; reject=fail})
 return {promise, resolve, reject}
}

describe('Git read-only automatic refresh', ()=>{
 let browser:EventTarget, page:EventTarget & {visibilityState:string; hasFocus:()=>boolean}, focused:boolean
 let stop:()=>void
 beforeEach(()=>{
  vi.useFakeTimers()
  focused=true
  browser=new EventTarget()
  page=Object.assign(new EventTarget(), {visibilityState:'visible', hasFocus:()=>focused})
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', page)
  stop=()=>{}
 })
 afterEach(()=>{stop(); vi.unstubAllGlobals(); vi.useRealTimers()})
 function observe(read:()=>Promise<GitStatus>) {
  const states:GitReadState[]=[]
  const watcher=startGitStatusRefresh(read, state=>states.push(state))
  stop=watcher.stop
  return {...watcher, states}
 }
 async function flush(){await vi.advanceTimersByTimeAsync(0)}
 function blur(){focused=false;browser.dispatchEvent(new Event('blur'))}
 function focus(){focused=true;browser.dispatchEvent(new Event('focus'))}
 function visibility(value:string){page.visibilityState=value;page.dispatchEvent(new Event('visibilitychange'))}

 it('reads on entry and polls every 10 seconds without clearing the last result while loading', async()=>{
  const next=pending<GitStatus>()
  const read=vi.fn<()=>Promise<GitStatus>>().mockResolvedValueOnce(clean).mockReturnValueOnce(next.promise)
  const {states}=observe(read)
  await flush()
  expect(read).toHaveBeenCalledTimes(1)
  expect(states.at(-1)).toEqual({status:clean, error:'', loading:false})
  await vi.advanceTimersByTimeAsync(9999)
  expect(read).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(read).toHaveBeenCalledTimes(2)
  expect(states.at(-1)).toEqual({status:clean, error:'', loading:true})
  next.resolve(changed);await flush()
  expect(states.at(-1)).toEqual({status:changed, error:'', loading:false})
 })

 it('does not query a hidden/unfocused page and refreshes once when returning to the foreground', async()=>{
  page.visibilityState='hidden';focused=false
  const read=vi.fn(async()=>clean)
  observe(read)
  await vi.advanceTimersByTimeAsync(30000)
  expect(read).not.toHaveBeenCalled()
  visibility('visible');await flush()
  expect(read).not.toHaveBeenCalled()
  focus();await flush()
  browser.dispatchEvent(new Event('focus'));visibility('visible');await flush()
  expect(read).toHaveBeenCalledTimes(1)
 })

 it('pauses on blur or hidden state and restarts immediately on return', async()=>{
  const read=vi.fn(async()=>clean)
  observe(read);await flush()
  blur();await vi.advanceTimersByTimeAsync(30000)
  expect(read).toHaveBeenCalledTimes(1)
  focus();await flush();expect(read).toHaveBeenCalledTimes(2)
  visibility('hidden');await vi.advanceTimersByTimeAsync(30000)
  expect(read).toHaveBeenCalledTimes(2)
  visibility('visible');await flush();expect(read).toHaveBeenCalledTimes(3)
 })

 it('manual refresh also works when WebView focus tracking is stale', async()=>{
  observe(vi.fn(async()=>clean));await flush()
  focused=false
  const read=vi.fn(async()=>changed),{refresh}=observe(read)
  refresh();await flush()
  expect(read).toHaveBeenCalledTimes(1)
 })

 it('coalesces manual refresh, timer and focus events while a request is pending', async()=>{
  const next=pending<GitStatus>(),read=vi.fn(()=>next.promise)
  const {refresh}=observe(read)
  refresh();refresh();blur();focus();await vi.advanceTimersByTimeAsync(30000)
  expect(read).toHaveBeenCalledTimes(1)
  next.resolve(clean);await flush()
  refresh();await flush()
  expect(read).toHaveBeenCalledTimes(2)
 })

 it('removes stale clean status on failure and retries after 10 seconds', async()=>{
  const read=vi.fn<()=>Promise<GitStatus>>().mockResolvedValueOnce(clean).mockRejectedValueOnce(new Error('Git 读取失败')).mockResolvedValue(changed)
  const {states,refresh}=observe(read)
  await flush();refresh();await flush()
  expect(states.at(-1)).toEqual({status:null,error:'Git 读取失败',loading:false})
  await vi.advanceTimersByTimeAsync(10000)
  expect(states.at(-1)).toEqual({status:changed,error:'',loading:false})
 })

 it('does not schedule more reads when an in-flight query finishes in the background', async()=>{
  const next=pending<GitStatus>(),read=vi.fn(()=>next.promise)
  observe(read);blur();next.resolve(clean);await flush()
  await vi.advanceTimersByTimeAsync(30000)
  expect(read).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
 })

 it('cleans up timers/listeners and ignores late results after leaving or changing project', async()=>{
  const next=pending<GitStatus>(),read=vi.fn(()=>next.promise)
  const {states,refresh}=observe(read)
  const count=states.length
  stop();next.resolve(clean);await flush()
  blur();focus();visibility('hidden');visibility('visible');refresh()
  await vi.advanceTimersByTimeAsync(30000)
  expect(read).toHaveBeenCalledTimes(1)
  expect(states).toHaveLength(count)
  expect(vi.getTimerCount()).toBe(0)
 })

 it('cleans up an already scheduled poll', async()=>{
  const read=vi.fn(async()=>clean)
  observe(read);await flush();expect(vi.getTimerCount()).toBe(1)
  stop();await vi.advanceTimersByTimeAsync(30000)
  expect(read).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
 })
})

it('formats Git check time in the viewer local timezone, with a safe invalid-value fallback',()=>{
 expect(formatGitCheckedAt(clean.checked_at)).toBe(new Date(clean.checked_at).toLocaleString('zh-CN',{hour12:false}))
 expect(formatGitCheckedAt(clean.checked_at)).not.toContain('T06:00:00.000Z')
 expect(formatGitCheckedAt('not-a-date')).toBe('未知')
})
