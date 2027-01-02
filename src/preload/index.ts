import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { CrewdeckApi, Live, ReleaseUpdateStatus } from '../shared/types'
import type { 额度脑 } from '../shared/quota'

// 页面能用的只有这几个口，全部转给主进程；主进程再核对来源。

const api: CrewdeckApi = {
  boot: () => ipcRenderer.invoke('crewdeck:boot'),
  list: () => ipcRenderer.invoke('crewdeck:list'),
  setEmployeeOrder: (ids) => ipcRenderer.invoke('crewdeck:reorder', ids),
  departments: () => ipcRenderer.invoke('crewdeck:departments'),
  departmentsAct: action => ipcRenderer.invoke('crewdeck:departments-act', action),
  departmentsAsk: () => ipcRenderer.invoke('crewdeck:departments-ask'),
  departmentsDraft: token => ipcRenderer.invoke('crewdeck:departments-draft', token),
  roster: () => ipcRenderer.invoke('crewdeck:roster'),
  rosterAct: act => ipcRenderer.invoke('crewdeck:roster-act', act),
  departmentsStop: () => ipcRenderer.invoke('crewdeck:departments-stop'),
  daily: (id, enabled, all) => ipcRenderer.invoke('crewdeck:daily', id, enabled, all),
  dailyReport: (id, day) => ipcRenderer.invoke('crewdeck:daily-report', id, day),
  profileHelpers: id => ipcRenderer.invoke('crewdeck:profile-helpers', id),
  profileContext: id => ipcRenderer.invoke('crewdeck:profile-context', id),
  detail: (id, seq) => ipcRenderer.invoke('crewdeck:detail', id, seq),
  send: (id, text, files) => ipcRenderer.invoke('crewdeck:send', id, text, files),
  submit: (id, text, files) => ipcRenderer.invoke('crewdeck:submit', id, text, files),
  queueAction: (id, key, action) => ipcRenderer.invoke('crewdeck:queue-action', id, key, action),
  retry: (id) => ipcRenderer.invoke('crewdeck:retry', id),
  pathOf: (file) => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },
  thumb: (id, seq, i) => ipcRenderer.invoke('crewdeck:thumb', id, seq, i),
  openImage: (id, seq, i) => ipcRenderer.invoke('crewdeck:open-image', id, seq, i),
  deleteRoutine: (id, 任务) => ipcRenderer.invoke('crewdeck:delete-routine', id, 任务),
  setRoutine: (id, 任务, 开着) => ipcRenderer.invoke('crewdeck:set-routine', id, 任务, 开着),
  watch: id => ipcRenderer.invoke('crewdeck:watch', id),
  setWatch: (id, 线, 开着) => ipcRenderer.invoke('crewdeck:watch-set', id, 线, 开着),
  deleteWatch: (id, 线) => ipcRenderer.invoke('crewdeck:watch-delete', id, 线),
  removeEmployee: (id, clones) => ipcRenderer.invoke('crewdeck:remove', id, clones),
  openClone: (id) => ipcRenderer.invoke('crewdeck:open-clone', id),
  closeClone: (id, mode) => ipcRenderer.invoke('crewdeck:close-clone', id, mode),
  restoreChief: () => ipcRenderer.invoke('crewdeck:restore-chief'),
  createDemo: () => ipcRenderer.invoke('crewdeck:create-demo'),
  setPeerAccess: (id, key, enabled) => ipcRenderer.invoke('crewdeck:set-peer-access', id, key, enabled),
  rename: (id, name) => ipcRenderer.invoke('crewdeck:rename', id, name),
  listDrafts: () => ipcRenderer.invoke('crewdeck:drafts'),
  hire: (id, 凭据) => ipcRenderer.invoke('crewdeck:hire', id, 凭据),
  retryLongPage: id => ipcRenderer.invoke('crewdeck:retry-long-page', id),
  decideLongPage: (id, token, use) => ipcRenderer.invoke('crewdeck:decide-long-page', id, token, use),
  acceptGuard: (id, token) => ipcRenderer.invoke('crewdeck:accept-guard', id, token),
  openFolder: (id) => ipcRenderer.invoke('crewdeck:open-folder', id),
  openLink: (href, id) => ipcRenderer.invoke('crewdeck:open-link', href, id),
  revealDelivery: (href) => ipcRenderer.invoke('crewdeck:reveal-delivery', href),
  readText: (href, id, from, exact) => ipcRenderer.invoke('crewdeck:read-text', href, id, from, exact),
  noteOpened: (id, file, 指纹, 改于) => ipcRenderer.invoke('crewdeck:note-opened', id, file, 指纹, 改于),
  runtime: (id, now) => ipcRenderer.invoke('crewdeck:runtime', id, now),
  refreshModels: (id) => ipcRenderer.invoke('crewdeck:refresh-models', id),
  sidebar: (id) => ipcRenderer.invoke('crewdeck:sidebar', id),
  command: (id, number, action) => ipcRenderer.invoke('crewdeck:command', id, number, action),
  progress: (id) => ipcRenderer.invoke('crewdeck:progress', id),
  answer: (id, card, a) => ipcRenderer.invoke('crewdeck:answer', id, card, a),
  pickChoice: (id, 序号, answers, files) => ipcRenderer.invoke('crewdeck:pick-choice', id, 序号, answers, files),
  stop: (id, keep) => ipcRenderer.invoke('crewdeck:stop', id, keep),
  switchPreview: (id, to) => ipcRenderer.invoke('crewdeck:switch-preview', id, to),
  switchOptions: (id, to, model) => ipcRenderer.invoke('crewdeck:switch-options', id, to, model),
  cancelConnection: (id, request) => ipcRenderer.invoke('crewdeck:cancel-connection', id, request),
  newChat: (id) => ipcRenderer.invoke('crewdeck:new-chat', id),
  undoNewChat: (id) => ipcRenderer.invoke('crewdeck:new-chat', id, true),
  switchBrain: (id, to, setting, request, shown) => ipcRenderer.invoke('crewdeck:switch', id, to, setting, request, shown),
  setBrainSetting: (id, brain, s) => ipcRenderer.invoke('crewdeck:brain-setting', id, brain, s),
  handoff: (id, file) => ipcRenderer.invoke('crewdeck:handoff', id, file),
  settings: () => ipcRenderer.invoke('crewdeck:settings'),
  openSettings: (tab) => ipcRenderer.invoke('crewdeck:open-settings', tab),
  skills: () => ipcRenderer.invoke('crewdeck:skills'),
  revealSkill: (id) => ipcRenderer.invoke('crewdeck:reveal-skill', id),
  requestSkill: (id) => ipcRenderer.invoke('crewdeck:request-skill', id),
  onSkillRequest: (cb) => {
    const fn = (_e: unknown, text: string) => cb(text)
    ipcRenderer.on('crewdeck:skill-request', fn)
    return () => ipcRenderer.removeListener('crewdeck:skill-request', fn)
  },
  inspectBrain: (id, provider) => ipcRenderer.invoke('crewdeck:inspect-brain', id, provider),
  brainAccess: (action, id) => ipcRenderer.invoke('crewdeck:brain-access', action, id),
  apiKeys: action => ipcRenderer.invoke('crewdeck:api-keys', action),
  answerKey: (id, card, secret) => ipcRenderer.invoke('crewdeck:answer-key', id, card, secret),
  providerList: () => ipcRenderer.invoke('crewdeck:provider-list'),
  providerSetKey: (id, key) => ipcRenderer.invoke('crewdeck:provider-set-key', id, key),
  providerAddModel: (id, name) => ipcRenderer.invoke('crewdeck:provider-add-model', id, name),
  providerUpdateModel: (id, modelId, effort) => ipcRenderer.invoke('crewdeck:provider-update-model', id, modelId, effort),
  providerRemoveModel: (id, modelId) => ipcRenderer.invoke('crewdeck:provider-remove-model', id, modelId),
  providerTest: (id, modelName) => ipcRenderer.invoke('crewdeck:provider-test', id, modelName),
  usageRoster: () => ipcRenderer.invoke('crewdeck:usage-roster'),
  usagePage: (查询) => ipcRenderer.invoke('crewdeck:usage-page', 查询),
  usageStaffFirst: () => ipcRenderer.invoke('crewdeck:usage-staff-first'),
  usageStaff: () => ipcRenderer.invoke('crewdeck:usage-staff'),
  usageStaffLeave: () => ipcRenderer.invoke('crewdeck:usage-staff-leave'),
  usageStaffGo: (id, 身份) => ipcRenderer.invoke('crewdeck:usage-staff-go', id, 身份),
  onUsageInvalidated: (cb: () => void) => {
    const fn = () => cb()
    ipcRenderer.on('crewdeck:usage-invalidated', fn)
    return () => ipcRenderer.removeListener('crewdeck:usage-invalidated', fn)
  },
  quota: (脑) => ipcRenderer.invoke('crewdeck:quota', 脑),
  noteQuota: (id, brain) => ipcRenderer.invoke('crewdeck:note-quota', id, brain),
  quotaPreview: (脑) => ipcRenderer.invoke('crewdeck:quota-preview', 脑),
  onQuotaInvalid: (cb) => {
    const fn = (_e: unknown, 脑: 额度脑) => cb(脑)
    ipcRenderer.on('crewdeck:quota-invalid', fn)
    return () => ipcRenderer.removeListener('crewdeck:quota-invalid', fn)
  },
  about: () => ipcRenderer.invoke('crewdeck:about'),
  whatsNew: (action) => ipcRenderer.invoke('crewdeck:whats-new', action),
  latestRelease: () => ipcRenderer.invoke('crewdeck:latest-release'),
  onReleaseStatus: (cb) => {
    const listener = (_event: unknown, status: ReleaseUpdateStatus | undefined) => cb(status)
    ipcRenderer.on('crewdeck:release-status', listener)
    return () => ipcRenderer.removeListener('crewdeck:release-status', listener)
  },
  onUpdateRestartConfirmation: (cb) => {
    const listener = () => cb()
    ipcRenderer.on('crewdeck:confirm-update-restart', listener)
    return () => ipcRenderer.removeListener('crewdeck:confirm-update-restart', listener)
  },
  restartForUpdate: (count) => ipcRenderer.invoke('crewdeck:restart-for-update', count),
  openLatestRelease: (onlyPage) => ipcRenderer.invoke('crewdeck:open-latest-release', onlyPage === true),
  checkRelease: () => ipcRenderer.invoke('crewdeck:check-release'),
  viewing: (id, focused) => ipcRenderer.invoke('crewdeck:viewing', id, focused),
  unseen: () => ipcRenderer.invoke('crewdeck:unseen'),
  older: (id, before) => ipcRenderer.invoke('crewdeck:older', id, before),
  hired: () => ipcRenderer.invoke('crewdeck:hired'),
  setSettings: (s) => ipcRenderer.invoke('crewdeck:set-settings', s),
  notificationPermission: () => ipcRenderer.invoke('crewdeck:notification-permission'),
  notificationAction: (action) => ipcRenderer.invoke('crewdeck:notification-action', action),
  onLive: (cb) => {
    const fn = (_e: unknown, l: Live) => cb(l)
    ipcRenderer.on('crewdeck:live', fn)
    return () => ipcRenderer.removeListener('crewdeck:live', fn)
  }
}

contextBridge.exposeInMainWorld('crewdeck', api)
