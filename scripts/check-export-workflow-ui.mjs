import { readFile } from 'node:fs/promises'

// Exercise the renderer without opening a native save picker or writing an export.
export async function checkExportWorkflow(cdp, projectPath, screenshotPath) {
  const original = await readFile(projectPath, 'utf8')
  const wait = condition => cdp.waitFor(condition, 12_000)
  const dialog = 'document.querySelector(\'[role="dialog"][aria-modal="true"]\')'
  const button = (label, parent = dialog) =>
    `[...${parent}.querySelectorAll('button')].find(item => item.textContent.trim() === ${JSON.stringify(label)})`
  const click = async target => {
    await wait(`${target} && !${target}.disabled`)
    await cdp.evaluate(`${target}.click()`)
  }
  const edit = async (selector, value) => {
    await wait(`document.querySelector('${selector}')`)
    await cdp.evaluate(`(() => {
      const el = document.querySelector('${selector}')
      el.focus()
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await cdp.evaluate(`document.querySelector('${selector}').blur()`)
  }
  const open = async () => {
    await click(button('导出', 'document'))
    await wait(`${dialog} && ${dialog}.contains(document.activeElement) &&
      document.getElementById(${dialog}.getAttribute('aria-labelledby'))?.textContent.trim() === '导出视频'`)
    // A high z-index on preview handles can leave an apparently open modal unclickable.
    await wait(`(() => {
      const target = ${button('批量导出')}
      if (!target) return false
      const rect = target.getBoundingClientRect()
      return target.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    })()`)
  }
  const cancel = async () => {
    await click(button('取消'))
    await wait(`!${dialog}`)
  }

  await cdp.evaluate(`document.querySelector('button[aria-label="暂停"]')?.click()`)
  await open()
  await click(button('批量导出'))
  await click(button('按片段填充'))
  const rows = `${dialog}.querySelectorAll('button[aria-label^="移除范围"]')`
  await wait(`[...${rows}].flatMap(row =>
    [...row.parentElement.querySelectorAll('input')].map(input => input.value)).join(',') === '0,4,4,8'`)
  const start = button('开始导出')
  await click(button('添加范围'))
  await wait(`${rows}.length === 3 && ${start}.disabled`)
  await click(`${dialog}.querySelector('button[aria-label="移除范围 3"]')`)
  await wait(`${rows}.length === 2 && !${start}.disabled`)
  await click(`[...${dialog}.querySelectorAll('label')].find(el => el.textContent.includes('限制每个文件大小'))`)
  const size = 'input[aria-label="目标大小 (MB)"]'
  await edit(size, '0')
  await wait(`${start}.disabled && ${dialog}.textContent.includes('请检查范围或提高大小上限')`)
  await edit(size, '2')
  await wait(`!${start}.disabled && ${dialog}.textContent.includes('自动分配码率') &&
    ${dialog}.textContent.includes('≤ 2 MB') && ${dialog}.textContent.includes('2 个文件')`)
  await cdp.capture(screenshotPath.replace(/\.png$/i, '-export-batch.png'))
  await cancel()
  await open()
  await wait(`${rows}.length === 0 && !${dialog}.querySelector('${size}') && !${start}.disabled`)
  await cancel()

  // The synthetic project deliberately has no stored privacy operation.
  await click(`document.querySelector('#inspector-tab-clip')`)
  await click(`document.querySelector('[data-timeline-clip]')`)
  const privacy = `document.querySelector('[role="group"][aria-label="马赛克与模糊"]')`
  await wait(privacy)
  await click(button('马赛克', privacy))
  await wait(`document.querySelector('canvas[data-preview-mask="mosaic"]')?.width === 640`)
  await cdp.evaluate(`${privacy}.scrollIntoView({ block: 'start' })`)
  await cdp.capture(screenshotPath.replace(/\.png$/i, '-mosaic.png'))
  await click(button('模糊', privacy))
  await wait(`document.querySelector('canvas[data-preview-mask="blur"]')?.height === 360`)
  await click(button('关闭', privacy))
  await wait(`!document.querySelector('[data-preview-mask], [data-preview-mask-handle]')`)

  // Exercise the real packaged decoder, CSS geometry, pointer capture and one-step undo.
  const clipPanel = "document.querySelector('#inspector-panel-clip')"
  await click(button('画面裁切', clipPanel))
  await wait(`document.querySelector('[data-crop-frame] video')?.readyState >= 2`)
  await click(button('1:1'))
  await click(button('匹配裁切'))
  await wait(`${dialog}.textContent.includes('360 × 360')`)
  const dragPoint = await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-crop-selection]').getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...dragPoint, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...dragPoint, x: dragPoint.x + 32, button: 'left', buttons: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...dragPoint, x: dragPoint.x + 32, button: 'left', clickCount: 1 })
  await wait(`parseFloat(document.querySelector('[data-crop-selection]').style.left) > 22`)
  await cdp.capture(screenshotPath.replace(/\.png$/i, '-crop.png'))
  await click(button('应用裁切'))
  const stage = "document.querySelector('[data-preview-timeline-time]')"
  const layer = "document.querySelector('[data-preview-crop] video[data-preview-video=main]')"
  await wait(`!${dialog} && ${layer} && parseFloat(${layer}.style.left) < -39 &&
    Math.abs(${stage}.clientWidth - ${stage}.clientHeight) <= 1`)
  await cdp.evaluate(`document.querySelector('[aria-label="时间线编辑区"]').focus()`)
  for (const type of ['rawKeyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, code: 'KeyZ', key: 'z', windowsVirtualKeyCode: 90, modifiers: 2 })
  }
  await wait(`!document.querySelector('[data-preview-crop]') && ${stage}.clientWidth > ${stage}.clientHeight`)
  console.log('Crop UI QA: square preset, source drag, canvas resize, live video and undo passed')

  await click(`document.querySelector('#inspector-tab-subtitles')`)
  const panel = `document.querySelector('#inspector-panel-subtitles')`
  await wait(panel)
  await click(button('添加标题', panel))
  const preview = `document.querySelector('[data-preview-title]')`
  const track = `document.querySelector('[data-text-track="titles"]')`
  await wait(`${preview} && ${track}`)
  await edit('#inspector-panel-subtitles textarea', 'zClip QA')
  await wait(`${preview}?.textContent === 'zClip QA' && ${track}?.textContent.includes('zClip QA')`)
  const { x, y } = await cdp.evaluate(`(() => {
    const rect = ${preview}.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y - 80, button: 'left', buttons: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y - 80, button: 'left', clickCount: 1 })
  await wait(`parseFloat(${preview}?.style.top) < 45`)
  await cdp.capture(screenshotPath.replace(/\.png$/i, '-title.png'))
  await click(`${panel}.querySelector('[aria-label="删除标题"], [aria-label="删除字幕"]')`)
  await wait(`!${track} && !${preview} && !${panel}.querySelector('textarea')`)
  await click(`document.querySelector('#inspector-tab-clip')`)
  if (await readFile(projectPath, 'utf8') !== original) throw new Error('Testing export and titles changed the source project')
  console.log('Export UI QA: accessible dialog, batch ranges, target size validation, cancellation, mosaic, blur, title editing and dragging passed')
}
