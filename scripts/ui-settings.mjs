// Theme, language and software updates live in the Settings dialog.
// These helpers drive that dialog for the packaged-app QA scripts.

const THEME_LABELS = { light: ['浅色', 'Light'], dark: ['深色', 'Dark'], system: ['跟随系统', 'System'] }
const LANGUAGE_LABELS = { zh: ['中文'], en: ['English'] }

async function clickDialogButton(cdp, labels) {
  const clicked = await cdp.evaluate(`(() => {
    const labels = ${JSON.stringify(labels)}
    const button = [...document.querySelectorAll('[role="dialog"] button')]
      .find((item) => labels.includes(item.textContent.trim()) || labels.includes(item.getAttribute('aria-label')))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (!clicked) throw new Error(`Missing Settings control: ${labels.join(' / ')}`)
}

export async function openSettings(cdp) {
  await cdp.evaluate(`document.querySelector('button[aria-label="设置"], button[aria-label="Settings"]')?.click()`)
  await cdp.waitFor(`document.querySelector('[role="dialog"] nav')`)
}

export async function closeDialog(cdp) {
  await cdp.evaluate(`document.querySelector('[role="dialog"] button[aria-label="关闭弹窗"], [role="dialog"] button[aria-label="Close dialog"]')?.click()`)
  await cdp.waitFor(`!document.querySelector('[role="dialog"]')`)
}

/** theme: 'light' | 'dark' | 'system'; language: 'zh' | 'en'. Either may be omitted. */
export async function setPreferences(cdp, { theme, language } = {}) {
  await openSettings(cdp)
  if (theme) {
    await clickDialogButton(cdp, THEME_LABELS[theme])
    if (theme !== 'system') await cdp.waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`)
  }
  if (language) {
    await clickDialogButton(cdp, LANGUAGE_LABELS[language])
    await cdp.waitFor(`document.documentElement.lang === ${JSON.stringify(language === 'en' ? 'en' : 'zh-CN')}`)
  }
  await closeDialog(cdp)
}

/** Settings hands over to the update dialog; resolves once that dialog is the only one left. */
export async function openSoftwareUpdates(cdp) {
  await openSettings(cdp)
  await clickDialogButton(cdp, ['软件更新', 'Software updates'])
  await cdp.waitFor(`document.querySelectorAll('[role="dialog"]').length === 1 && !document.querySelector('[role="dialog"] nav')`)
}
