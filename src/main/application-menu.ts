import { Menu, type MenuItem, type MenuItemConstructorOptions } from 'electron'
import type { AppLanguage } from '../shared/types'

const chineseLabels: Record<string, string> = {
  filemenu: '文件', editmenu: '编辑', viewmenu: '视图', windowmenu: '窗口',
  quit: '退出 zClip', close: '关闭窗口', undo: '撤销', redo: '重做', cut: '剪切',
  copy: '复制', paste: '粘贴', delete: '删除', selectall: '全选', reload: '重新加载',
  forcereload: '强制重新加载', toggledevtools: '开发者工具', resetzoom: '实际大小',
  zoomin: '放大', zoomout: '缩小', togglefullscreen: '切换全屏', minimize: '最小化', zoom: '缩放窗口',
  about: '关于 zClip', services: '服务', hide: '隐藏 zClip', hideothers: '隐藏其他应用',
  unhide: '全部显示', front: '所有窗口前置', pasteandmatchstyle: '粘贴并匹配样式',
  Substitutions: '替换', showsubstitutions: '显示替换选项', togglesmartquotes: '智能引号',
  togglesmartdashes: '智能破折号', toggletextreplacement: '文本替换', Speech: '朗读',
  startspeaking: '开始朗读', stopspeaking: '停止朗读'
}

function chineseTemplate(items: readonly MenuItem[]): MenuItemConstructorOptions[] {
  return items.map(({ type, role, label, submenu }) => ({
    type, role,
    label: chineseLabels[role?.toLowerCase() ?? ''] ?? chineseLabels[label] ?? label,
    ...(submenu && { submenu: chineseTemplate(submenu.items) })
  }))
}

let currentLanguage: AppLanguage | undefined
export function nativeText(chinese: string, english: string): string {
  return currentLanguage === 'en' ? english : chinese
}

export function installApplicationMenu(language: AppLanguage): void {
  if (language === currentLanguage) return
  // Expand Electron's platform-specific roles, then set labels before native
  // items are inserted. Roles retain their commands, shortcuts and OS behavior.
  const standard = Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
  ])
  Menu.setApplicationMenu(language === 'en' ? standard : Menu.buildFromTemplate(chineseTemplate(standard.items)))
  currentLanguage = language
}
