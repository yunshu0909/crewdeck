import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { writeMainLog } from '../../src/main/main-log'
import { protect } from '../../src/main/api-keys/mask'
import { tempPlace } from './helpers'

it('整-10 主日志按字节轮换共三份，写入前打码，换行不能伪造第二条记录', () => {
  const { state } = tempPlace()
  const file = path.join(state, 'crewdeck.log')
  const read = (suffix = '') => fs.readFileSync(file + suffix, 'utf8')
  const marker = '仅供演练的隐藏字串'
  protect(marker)
  writeMainLog('warn', marker + '\n第二行', state)
  expect(read()).toContain('[warn]')
  expect(read()).toContain('已打码')
  expect(read()).not.toContain(marker)
  expect(read().trim().split('\n')).toHaveLength(1)
  for (let i = 1; i <= 3; i++) {
    fs.truncateSync(file, 5 * 1024 * 1024 - 2)
    writeMainLog('error', '新行' + i, state)
    expect(read()).toContain('新行' + i)
    expect(fs.statSync(file).size).toBeLessThan(1024)
  }
  expect(fs.readdirSync(state).sort()).toEqual(['crewdeck.log', 'crewdeck.log.1', 'crewdeck.log.2'])
  expect(read('.1')).toContain('新行2')
  expect(read('.2')).toContain('新行1')
})

it('整-10 写失败无异常，日志路径是链接时不动目标', () => {
  const { root, state } = tempPlace()
  const target = path.join(root, '其他文件')
  fs.writeFileSync(target, '原样')
  fs.symlinkSync(target, path.join(state, 'crewdeck.log'))
  expect(() => writeMainLog('error', '写失败', target)).not.toThrow()
  writeMainLog('warn', '不能写进目标', state)
  expect(fs.readFileSync(target, 'utf8')).toBe('原样')
})
