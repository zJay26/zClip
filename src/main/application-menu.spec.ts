// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { Menu } from 'electron'
import { installApplicationMenu, nativeText } from './application-menu'

vi.mock('electron', () => ({ Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() } }))

it('localizes nested native items at startup and restores the standard roles and language on toggle', () => {
  const standard = { items: [
    { role: 'filemenu', label: 'File', type: 'submenu', submenu: { items: [{ role: 'quit', label: 'Quit', type: 'normal' }] } },
    { role: 'editmenu', label: 'Edit', type: 'submenu', submenu: { items: [
      { role: 'undo', label: 'Undo', type: 'normal' }, { type: 'separator', label: '' },
      { label: 'Speech', type: 'submenu', submenu: { items: [{ role: 'startspeaking', label: 'Start Speaking', type: 'normal' }] } }
    ] } },
    { role: 'viewmenu', label: 'View', type: 'submenu' }, { role: 'windowmenu', label: 'Window', type: 'submenu' }
  ] } as unknown as Menu
  vi.mocked(Menu.buildFromTemplate).mockReturnValue(standard)
  installApplicationMenu('zh-CN')
  const localized = vi.mocked(Menu.buildFromTemplate).mock.calls[1][0]
  expect(localized.map((item) => item.label)).toEqual(['文件', '编辑', '视图', '窗口'])
  expect(localized[0].submenu).toMatchObject([{ role: 'quit', label: '退出 zClip' }])
  expect(localized[1].submenu).toMatchObject([{ role: 'undo', label: '撤销' }, { type: 'separator' },
    { label: '朗读', submenu: [{ role: 'startspeaking', label: '开始朗读' }] }])
  expect(nativeText('打开', 'Open')).toBe('打开')
  installApplicationMenu('en')
  expect(Menu.setApplicationMenu).toHaveBeenLastCalledWith(standard)
  expect(nativeText('打开', 'Open')).toBe('Open')
  installApplicationMenu('zh-CN')
  expect(Menu.setApplicationMenu).toHaveBeenCalledTimes(3)
})
