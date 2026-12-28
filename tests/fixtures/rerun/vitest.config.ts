import { defineConfig } from 'vitest/config'

export default defineConfig({ test: { include: ['tests/fixtures/rerun/unit.case.ts'], root: '.' } })
