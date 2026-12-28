// vitest 的 JSON 报告不写「被打断」、「测试外面冒出来的错」和分组自己的收尾错。这里补记一笔，完整测试据此判断报告能不能信。
import fs from 'node:fs'

export default class {
  onTestRunEnd(modules, errors, reason) {
    // 文件和分组自己的错（beforeAll、afterAll 里抛的）不属于哪一项，单独重跑某一项查不出来
    const around = modules.flatMap(m => [m, ...m.children.allSuites()]).flatMap(x => x.errors()).length
    if (process.env.VITEST_END_FILE) fs.writeFileSync(process.env.VITEST_END_FILE, JSON.stringify({ 外面的错: errors.length + around, 怎么结束: reason }))
  }
}
