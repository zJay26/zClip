import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SubtitleControl from '../components/Controls/SubtitleControl'
import ParamSlider from '../components/common/ParamSlider'
import { useProjectStore } from '../stores/project-store'
import { commitProjectDrafts } from '../stores/project-drafts'

const project = useProjectStore.getState
const save = vi.fn(async () => ({ success: true }))

beforeEach(() => {
  project().reset()
  save.mockClear()
  vi.stubGlobal('api', { saveProjectFile: save, clearAutosave: async () => ({ success: true }), getRecentProjects: async () => [] })
  project().restoreProjectData(project().buildProjectData(), 'D:/test/edit.zclip')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); project().reset() })

it('saves text and time while still focused and blocks an invalid draft', async () => {
  const cue = project().addSubtitle({ startTime: 0, endTime: 2, text: 'old' })!
  project().selectSubtitle(cue.id)
  render(<SubtitleControl />)
  const field = screen.getByRole('textbox', { name: '字幕文本' })
  field.focus()
  fireEvent.change(field, { target: { value: 'new' } })
  await act(async () => { expect(await project().saveProject()).toBe(true) })
  expect(field).toHaveFocus()
  expect(save).toHaveBeenLastCalledWith('D:/test/edit.zclip', expect.objectContaining({
    schemaVersion: 2, subtitles: [expect.objectContaining({ text: 'new' })]
  }))
  const end = screen.getByRole('spinbutton', { name: '结束（秒）' })
  end.focus()
  fireEvent.change(end, { target: { value: '0' } })
  await act(async () => { expect(await project().saveProject()).toBe(false) })
  expect(end).toHaveFocus()
  expect(save).toHaveBeenCalledTimes(1)
  fireEvent.change(end, { target: { value: '3.5' } })
  await act(async () => { expect(await project().saveProject()).toBe(true) })
  expect(save).toHaveBeenLastCalledWith('D:/test/edit.zclip', expect.objectContaining({
    subtitles: [expect.objectContaining({ text: 'new', endTime: 3.5 })]
  }))
})

it('restricts long search results to a window of rows and makes the final row reachable', () => {
  project().replaceSubtitles(Array.from({ length: 5000 }, (_, i) => ({ startTime: i, endTime: i + 1, text: 'cue ' + i })))
  const { container } = render(<SubtitleControl />)
  expect(container.querySelectorAll('[data-cue-row]').length).toBeLessThan(20)
  const scroll = container.querySelector('[data-cue-row]')!.parentElement!.parentElement!
  fireEvent.scroll(scroll, { target: { scrollTop: 159808 } })
  expect(screen.getByText('cue 4999')).toBeVisible()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cue 4311' } })
  expect(screen.getByText('cue 4311')).toBeVisible()
})

it('commits a typed slider value and rejects invalid input until it is corrected or reverted', () => {
  const onChange = vi.fn()
  render(<ParamSlider label="Scale" value={1} min={0} max={5} step={0.1} onChange={onChange} />)
  const input = screen.getByRole('textbox')
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: '2.5' } })
  act(() => { expect(commitProjectDrafts()).toBe(true) })
  expect(onChange).toHaveBeenCalledExactlyOnceWith(2.5)
  fireEvent.change(input, { target: { value: 'wrong' } })
  act(() => { expect(commitProjectDrafts()).toBe(false) })
  fireEvent.keyDown(input, { key: 'Escape' })
  act(() => { expect(commitProjectDrafts()).toBe(true) })
})
