import { claimRunTmp, killOrphanFakeBrains, killOrphanTestApps, releaseRunTmp } from './run-tmp'

// vitest 的 globalSetup、playwright 的 globalSetup/globalTeardown 都用它：开跑前收掉掐断留下的测试窗口，跑完删这次的临时文件夹。
export default function setup(): () => void {
  claimRunTmp()
  killOrphanTestApps()
  killOrphanFakeBrains()
  return () => {
    killOrphanFakeBrains()
    releaseRunTmp()
  }
}
