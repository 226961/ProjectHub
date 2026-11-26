import {describe,expect,it,vi} from 'vitest'
import {saveWithReceipt} from '../src/renderer/projects/FormPanel'
import type {Result} from '../src/shared/contracts'

const value={id:'execution',execution_id:'execution',verification_id:'verification',acceptance_id:null,task_revision:3}
const saved={ok:true as const,value}
const failure=(code:'STORAGE_ERROR'|'NOT_FOUND'|'CONFLICT'|'BUSINESS_RULE'|'INVALID_INPUT',message=code):Result<typeof value>=>({ok:false,error:{code,message}})

describe('result save receipt recovery',()=>{
 it('returns a normal save receipt without probing or repeating the write',async()=>{
  const save=vi.fn(async()=>saved),read=vi.fn(async()=>saved)
  expect(await saveWithReceipt(save,'request',read)).toEqual({kind:'saved',value})
  expect(save).toHaveBeenCalledTimes(1);expect(read).not.toHaveBeenCalled()
 })
 it.each(['transport','storage'])('confirms a lost %s response through a read-only receipt query',async mode=>{
  const save=mode==='transport'?vi.fn(async():Promise<Result<typeof value>>=>{throw new Error('response lost')}):vi.fn(async()=>failure('STORAGE_ERROR'))
  const read=vi.fn(async()=>saved)
  expect(await saveWithReceipt(save,'original-request',read)).toEqual({kind:'saved',value})
  expect(read).toHaveBeenCalledExactlyOnceWith('original-request');expect(save).toHaveBeenCalledTimes(1)
 })
 it.each(['NOT_FOUND','STORAGE_ERROR'] as const)('retains an unknown outcome when the receipt returns %s, without automatic replay',async code=>{
  const save=vi.fn(async()=>failure('STORAGE_ERROR')),read=vi.fn(async()=>failure(code))
  expect(await saveWithReceipt(save,'request',read)).toMatchObject({kind:'uncertain'})
  expect(save).toHaveBeenCalledTimes(1);expect(read).toHaveBeenCalledExactlyOnceWith('request')
 })
 it('retains the reason when both save and receipt transports fail',async()=>{
  const save=vi.fn(async():Promise<Result<typeof value>>=>{throw new Error('save disconnected')})
  const read=vi.fn(async():Promise<Result<typeof value>>=>{throw new Error('receipt disconnected')})
  const result=await saveWithReceipt(save,'request',read)
  expect(result).toEqual({kind:'uncertain',message:expect.stringContaining('receipt disconnected')})
  expect(save).toHaveBeenCalledTimes(1)
 })
 it.each(['CONFLICT','BUSINESS_RULE','INVALID_INPUT','NOT_FOUND'] as const)('reports explicit %s rejection without probing or retrying',async code=>{
  const save=vi.fn(async()=>failure(code)),read=vi.fn(async()=>saved)
  await expect(saveWithReceipt(save,'request',read)).rejects.toThrow(code)
  expect(read).not.toHaveBeenCalled();expect(save).toHaveBeenCalledTimes(1)
 })
})
