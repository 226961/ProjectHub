import { installRuntimeBridge } from './runtime/install'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

installRuntimeBridge()

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
