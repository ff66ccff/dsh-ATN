import { spawnSync } from 'node:child_process'

const files = ['admission', 'peers', 'recovery', 'stop', 'team']
  .map(name => `tests/integration/mesh/${name}.test.ts`)
const { status, error } = spawnSync(process.execPath, ['--import', 'tsx/esm', '--test', ...files], {
  env: { ...process.env, DSH_HOST_PROBES: '1' },
  stdio: 'inherit',
})
if (error) throw error
process.exitCode = status ?? 1
