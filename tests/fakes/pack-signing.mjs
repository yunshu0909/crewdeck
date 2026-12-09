// Node preload used only by pack tests. Keep the real keychain and private keys out of the test.
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const spawn = childProcess.spawnSync
const fixtureHash = '694CB8BE0F4B90B1CCD8747FD99314619A33EE10'
childProcess.spawnSync = (command, args, options) => {
  if (/(^|\/)git$/.test(command) && args[0] === 'diff' && process.env.PACK_TEST_RELEASE) {
    return { status: process.env.PACK_TEST_RELEASE === 'finalized' ? 0 : 1, stdout: '', stderr: '' }
  }
  if (command === '/usr/bin/security') {
    const hash = process.env.PACK_TEST_IDENTITY === 'replacement' ? 'F'.repeat(40) : fixtureHash
    const identity = process.env.PACK_TEST_IDENTITY === 'absent'
      ? '  0 identities found'
      : `  1) ${hash} "Crewdeck Local Signing" (CSSMERR_TP_NOT_TRUSTED)\n  1 identities found`
    return { status: 0, stdout: identity, stderr: '' }
  }
  if (process.env.PACK_TEST_NO_TOOLS === '1') {
    if (command === '/usr/bin/xcode-select') return { status: 1, stdout: '', stderr: '测试机器没有 Xcode 命令行工具' }
    if (['/usr/bin/xcrun', '/usr/bin/lipo'].includes(command)) throw new Error(`缺开发工具时不应调用 ${command}`)
  }
  const signing = command === '/usr/bin/codesign' ? args.indexOf('--sign') : -1
  if (signing >= 0) {
    if (process.env.PACK_TEST_SIGN_LOG) fs.appendFileSync(process.env.PACK_TEST_SIGN_LOG, args[signing + 1] + '\n')
    const fixtureArgs = [...args]
    fixtureArgs[signing + 1] = '-' // Produce a real, verifiable test bundle without a private key.
    return spawn(command, fixtureArgs, options)
  }
  if (command === '/usr/bin/codesign' && args.includes('--verify')) {
    const requirement = args.find((arg) => arg.startsWith('-R='))
    if (requirement?.includes('certificate leaf')) {
      if (!requirement.includes(fixtureHash)) return { status: 1, stdout: '', stderr: '错用签名身份' }
      // Only the certificate check needs a substitute. Keep the real bundle identifier check.
      return spawn(command, args.map((arg) => arg === requirement ? arg.split(' and certificate leaf')[0] : arg), options)
    }
  }
  return spawn(command, args, options)
}
syncBuiltinESMExports()
