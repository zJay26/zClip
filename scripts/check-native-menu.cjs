// Runs inside Electron so the assertions use the installed platform's real menu roles.
const assert = require('node:assert/strict')
const { app, Menu } = require('electron')
const { installApplicationMenu } = require('../src/main/application-menu.ts')

function snapshot(menu) {
  return menu.items.flatMap((item) => [
    { label: item.label, role: item.role, type: item.type, accelerator: item.accelerator },
    ...(item.submenu ? snapshot(item.submenu) : [])
  ])
}

app.whenReady().then(() => {
  installApplicationMenu('en')
  const standard = snapshot(Menu.getApplicationMenu())
  installApplicationMenu('zh-CN')
  const chinese = snapshot(Menu.getApplicationMenu())
  const commands = (items) => items.map(({ role, type, accelerator }) => ({ role, type, accelerator }))
  assert.deepEqual(commands(chinese), commands(standard))
  for (const item of chinese.filter((item) => item.type !== 'separator' && item.role !== 'appmenu')) {
    assert.match(item.label, /[\u4e00-\u9fff]/, `Untranslated menu item: ${item.label}`)
  }
  for (const label of ['文件', '编辑', '视图', '窗口', '复制', '切换全屏']) {
    assert.ok(chinese.some((item) => item.label === label), label)
  }
  installApplicationMenu('en')
  assert.deepEqual(snapshot(Menu.getApplicationMenu()), standard)
  console.log('Native menu roles, shortcuts and Chinese/English labels verified.')
  app.exit(0)
}).catch((error) => { console.error(error); app.exit(1) })
