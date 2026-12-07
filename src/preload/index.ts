import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { CrewdeckApi, Live } from '../shared/types'

// 页面能用的只有这几个口，全部转给主进程；主进程再核对来源。

const api: CrewdeckApi = {
  boot: () => ipcRenderer.invoke('crewdeck:boot'),
  list: () => ipcRenderer.invoke('crewdeck:list'),
  setEmployeeOrder: (ids) => ipcRenderer.invoke('crewdeck:reorder', ids),
  detail: (id) => ipcRenderer.invoke('crewdeck:detail', id),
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
  setRoutine: (id, 任务, 开着) => ipcRenderer.invoke('crewdeck:set-routine', id, 任务, 开着),
  removeEmployee: (id, clones) => ipcRenderer.invoke('crewdeck:remove', id, clones),
  openClone: (id) => ipcRenderer.invoke('crewdeck:open-clone', id),
  closeClone: (id, mode) => ipcRenderer.invoke('crewdeck:close-clone', id, mode),
  restoreChief: () => ipcRenderer.invoke('crewdeck:restore-chief'),
  createDemo: () => ipcRenderer.invoke('crewdeck:create-demo'),
  rename: (id, name) => ipcRenderer.invoke('crewdeck:rename', id, name),
  listDrafts: () => ipcRenderer.invoke('crewdeck:drafts'),
  hire: (id, 凭据) => ipcRenderer.invoke('crewdeck:hire', id, 凭据),
  acceptGuard: (id, token) => ipcRenderer.invoke('crewdeck:accept-guard', id, token),
  openFolder: (id) => ipcRenderer.invoke('crewdeck:open-folder', id),
  openLink: (href, id) => ipcRenderer.invoke('crewdeck:open-link', href, id),
  readText: (href, id, from, exact) => ipcRenderer.invoke('crewdeck:read-text', href, id, from, exact),
  noteOpened: (id, file, 指纹, 改于) => ipcRenderer.invoke('crewdeck:note-opened', id, file, 指纹, 改于),
  runtime: (id) => ipcRenderer.invoke('crewdeck:runtime', id),
  answer: (id, card, a) => ipcRenderer.invoke('crewdeck:answer', id, card, a),
  pickChoice: (id, 序号, answers) => ipcRenderer.invoke('crewdeck:pick-choice', id, 序号, answers),
  stop: (id) => ipcRenderer.invoke('crewdeck:stop', id),
  switchBrain: (id, to) => ipcRenderer.invoke('crewdeck:switch', id, to),
  setBrainSetting: (id, brain, s) => ipcRenderer.invoke('crewdeck:brain-setting', id, brain, s),
  handoff: (id, file) => ipcRenderer.invoke('crewdeck:handoff', id, file),
  settings: () => ipcRenderer.invoke('crewdeck:settings'),
  openSettings: () => ipcRenderer.invoke('crewdeck:open-settings'),
  usageRoster: () => ipcRenderer.invoke('crewdeck:usage-roster'),
  usagePage: (查询) => ipcRenderer.invoke('crewdeck:usage-page', 查询),
  quota: (脑) => ipcRenderer.invoke('crewdeck:quota', 脑),
  about: () => ipcRenderer.invoke('crewdeck:about'),
  viewing: (id, focused) => ipcRenderer.invoke('crewdeck:viewing', id, focused),
  unseen: () => ipcRenderer.invoke('crewdeck:unseen'),
  older: (id, before) => ipcRenderer.invoke('crewdeck:older', id, before),
  hired: () => ipcRenderer.invoke('crewdeck:hired'),
  setSettings: (s) => ipcRenderer.invoke('crewdeck:set-settings', s),
  onLive: (cb) => {
    const fn = (_e: unknown, l: Live) => cb(l)
    ipcRenderer.on('crewdeck:live', fn)
    return () => ipcRenderer.removeListener('crewdeck:live', fn)
  }
}

contextBridge.exposeInMainWorld('crewdeck', api)
