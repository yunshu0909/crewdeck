import { defineConfig } from '@playwright/test'
import os from 'node:os'
import path from 'node:path'

export default defineConfig({ testDir: '.', testMatch: 'window.case.ts', workers: 1, outputDir: path.join(os.tmpdir(), 'rerun-sample-' + process.pid) })
