import {z} from 'zod'
import type {Result} from './contracts'
export interface GitStatus {kind:'OK'|'UNBOUND'|'PATH_MISSING'|'UNAVAILABLE'|'NOT_REPOSITORY'|'NO_COMMITS'|'DETACHED'|'ERROR';branch:string|null;commit:string|null;dirty:boolean|null;message:string;checked_at:string}
export type BackupManifest = {
 schema_version:number;app_version:string;created_at:string;database_sha256:string
} & ({format:1;references:string[]} | {format:2;references:{count:number}})
export interface BackupInfo {directory:string;manifest:BackupManifest}
export interface RestorePreview extends BackupInfo {token:string;replaces:string}
export const gitInput=z.object({project_id:z.uuid()}).strict()
export interface GitCommitFile {path:string;old_path:string|null;status:string;insertions:number;deletions:number;binary:boolean}
export interface GitCommit {id:string;short_id:string;summary:string;body:string;author:string;authored_at:string;committed_at:string;parents:string[];files:GitCommitFile[];stats:{files:number;insertions:number;deletions:number;binary_files:number}}
export interface GitWorktree {files:{path:string;old_path:string|null;status:string;staged:boolean;unstaged:boolean;untracked:boolean}[];summary:{files:number;staged:number;unstaged:number;untracked:number;truncated:boolean}}
export interface GitHistory {kind:GitStatus['kind'];branch:string|null;commit:string|null;message:string;checked_at:string;commits:GitCommit[]|null;next_cursor:string|null;selected_commit:GitCommit|null;worktree:GitWorktree|null}
export const gitHistoryInput=gitInput.extend({before:z.string().regex(/^[0-9a-fA-F]{4,64}$/).nullable().default(null),page_size:z.number().int().min(1).max(100).default(50),commit:z.string().regex(/^[0-9a-fA-F]{4,64}$/).nullable().default(null)}).strict()
export interface GitHistoryInput {project_id:string;before?:string|null;page_size?:number;commit?:string|null}
export const relinkInput=gitInput.extend({request_id:z.uuid(),expected_revision:z.number().int().positive(),directory:z.string().min(1).max(1000),confirmed_same_project:z.literal(true)}).strict()
export const restoreInput=z.object({token:z.uuid(),confirmed:z.literal(true)}).strict()
export interface DataAPI {
 backup():Promise<Result<BackupInfo|null>>
 chooseRestore():Promise<Result<RestorePreview|null>>
 restore(input:z.input<typeof restoreInput>):Promise<Result<{recovery_directory:string}|null>>
 git(input:z.input<typeof gitInput>):Promise<Result<GitStatus>>
 gitHistory(input:GitHistoryInput):Promise<Result<GitHistory>>
 relink(input:z.input<typeof relinkInput>):Promise<Result<{id:string}>>
 recent():Promise<Result<{id:string;project_id:string;project_name:string;action:string;created_at:string;reason:string}[]>>
}
