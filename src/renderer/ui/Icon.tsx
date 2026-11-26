import type {ReactNode} from 'react'
import s from '../projects/workspace.module.css'
export type IconName='grid'|'folder'|'layers'|'idea'|'card'|'database'|'settings'|'arrow'|'check'|'alert'|'clock'|'plus'|'branch'
const paths:Record<IconName,ReactNode>={
 grid:<><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
 folder:<path d="M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7Z"/>,
 layers:<><path d="m12 3 10 5-10 5L2 8 12 3Z"/><path d="m2 12 10 5 10-5M2 16l10 5 10-5"/></>,
 idea:<><path d="M9 17c0-3-4-3-4-8a7 7 0 1 1 14 0c0 5-4 5-4 8H9ZM9 20h6M11 23h2"/></>,
 card:<><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h7M7 12h10M7 16h5"/></>,
 database:<><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v7c0 4 18 4 18 0V5M3 12v7c0 4 18 4 18 0v-7"/></>,
 settings:<><circle cx="12" cy="12" r="3"/><path d="m10 2 4 0 1 3 3 1 3 3-2 3 1 3-2 3-3 0-2 3h-4l-1-3-3-1-2-3 1-3-1-3 3-3h3l2-3Z"/></>,
 arrow:<path d="M4 12h16m-6-6 6 6-6 6"/>,check:<path d="m4 12 5 5L20 6"/>,alert:<><path d="m12 3 10 18H2L12 3Z"/><path d="M12 9v5m0 3v1"/></>,clock:<><circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/></>,plus:<path d="M12 4v16M4 12h16"/>,branch:<><circle cx="6" cy="4" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="20" r="2"/><path d="M6 6v12M6 14c0-5 12-1 12-6"/></>,
}
export function Icon({name,size=18}:{name:IconName;size?:number}){return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={s.icon}>{paths[name]}</svg>}
export function BrandMark(){return <span aria-hidden="true" className={s.brandMark}><i/><i/><i/><i/></span>}
