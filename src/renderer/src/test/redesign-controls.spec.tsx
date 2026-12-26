import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ParamSlider from '@renderer/components/common/ParamSlider'
import { ConfirmDialog, ToggleGroup } from '@renderer/components/ui'
import WelcomeScreen, { formatRelativeTime } from '@renderer/components/Layout/WelcomeScreen'
import { PreferencesProvider, usePreferences } from '@renderer/contexts/preferences'
import { useSnap } from '@renderer/components/Timeline/useSnap'
import { useProjectStore } from '@renderer/stores/project-store'
import { getPreviewGain, useUiStore } from '@renderer/stores/ui-store'

afterEach(() => {
  cleanup()
  useProjectStore.getState().reset()
  vi.unstubAllGlobals()
})

describe('parameter slider', () => {
  test('paints its fill on the track variable instead of the element background', () => {
    render(<ParamSlider label="Scale" value={2.5} min={0} max={10} step={0.5} onChange={() => {}} />)
    const slider = screen.getByRole('slider', { name: 'Scale' })
    expect(slider.style.getPropertyValue('--fill')).toBe('25%')
    expect(slider.style.background).toBe('')
  })

  test('double-click restores the default value and arrow keys step the number field', () => {
    const onChange = vi.fn()
    render(<ParamSlider label="Scale" value={2} min={0} max={4} step={0.5} defaultValue={1} onChange={onChange} />)
    fireEvent.doubleClick(screen.getByRole('slider', { name: 'Scale' }))
    expect(onChange).toHaveBeenLastCalledWith(1)

    const field = screen.getByRole('textbox')
    fireEvent.focus(field)
    fireEvent.keyDown(field, { key: 'ArrowUp' })
    expect(onChange).toHaveBeenLastCalledWith(2.5)
    fireEvent.keyDown(field, { key: 'ArrowDown', shiftKey: true })
    expect(onChange).toHaveBeenLastCalledWith(0)
  })
})

describe('toggle group', () => {
  test('marks the selected option and reports a new choice', () => {
    const onChange = vi.fn()
    render(
      <ToggleGroup
        label="Fit"
        value="contain"
        onChange={onChange}
        options={[{ value: 'contain', label: 'Fit' }, { value: 'cover', label: 'Fill' }, { value: 'stretch', label: 'Stretch', disabled: true }]}
      />
    )
    expect(screen.getByRole('button', { name: 'Fit' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Fill' })).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }))
    expect(onChange).toHaveBeenCalledWith('cover')
    expect(screen.getByRole('button', { name: 'Stretch' })).toBeDisabled()
  })

  test('shows no selection when the value matches no option', () => {
    render(<ToggleGroup label="Speed" value={null} onChange={() => {}} options={[{ value: 1, label: '1x' }, { value: 2, label: '2x' }]} />)
    expect(screen.getAllByRole('button').every((button) => button.getAttribute('aria-pressed') === 'false')).toBe(true)
  })
})

describe('confirm dialog', () => {
  test('runs the action only when confirmed', () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    const request = { title: 'Discard changes?', description: 'This cannot be undone.', confirmLabel: 'Discard', danger: true, onConfirm }
    const { rerender } = render(<ConfirmDialog request={request} onClose={onClose} />)
    expect(screen.getByRole('dialog', { name: 'Discard changes?' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)

    rerender(<ConfirmDialog request={request} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('system theme preference', () => {
  beforeEach(() => {
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
  })

  test('follows the OS setting and reacts when it changes', () => {
    let dark = false
    const listeners = new Set<() => void>()
    vi.stubGlobal('matchMedia', () => ({
      get matches() { return dark },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener)
    }))
    const setWindowTheme = vi.fn()
    vi.stubGlobal('api', { setWindowTheme })

    const Probe: React.FC = () => {
      const { theme, themePreference, setTheme } = usePreferences()
      return <button onClick={() => setTheme('system')}>{`${themePreference}:${theme}`}</button>
    }
    render(<PreferencesProvider><Probe /></PreferencesProvider>)
    expect(screen.getByRole('button')).toHaveTextContent('dark:dark')

    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toHaveTextContent('system:light')
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    expect(setWindowTheme).toHaveBeenLastCalledWith('system')

    dark = true
    act(() => listeners.forEach((listener) => listener()))
    expect(screen.getByRole('button')).toHaveTextContent('system:dark')
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })
})

describe('snapping toggle', () => {
  const clip = (id: string, startTime: number) => ({
    id, groupId: id, startTime, duration: 4, filePath: `D:\\${id}.mp4`, track: 'video' as const, trackIndex: 0,
    mediaInfo: { filePath: `D:\\${id}.mp4`, duration: 4, width: 640, height: 360, fps: 30,
      videoCodec: 'h264', audioCodec: '', hasVideo: true, hasAudio: false, sampleRate: 0, fileSize: 1 }
  })

  test('snaps to a nearby clip edge only while enabled', () => {
    useProjectStore.setState({ clips: [clip('a', 0), clip('b', 10)], timelineDuration: 14 })
    const { result, rerender } = renderHook(({ enabled }) => useSnap(enabled), { initialProps: { enabled: true } })

    let snapped = { time: 0, snapped: false }
    act(() => { snapped = result.current.checkSnap(4.05, 100, 'b') })
    expect(snapped).toEqual({ time: 4, snapped: true })

    act(() => result.current.clearSnapLine())
    rerender({ enabled: false })
    act(() => { snapped = result.current.checkSnap(4.05, 100, 'b') })
    expect(snapped).toEqual({ time: 4.05, snapped: false })
    act(() => { snapped = result.current.checkMoveSnap(6.02, 4, 100, 'b') })
    expect(snapped).toEqual({ time: 6.02, snapped: false })
  })
})

describe('editor ui store', () => {
  test('mute silences the preview gain without losing the volume', () => {
    useUiStore.getState().setPreviewVolume(0.6)
    expect(getPreviewGain(useUiStore.getState())).toBeCloseTo(0.6)
    useUiStore.getState().toggleMuted()
    expect(getPreviewGain(useUiStore.getState())).toBe(0)
    useUiStore.getState().toggleMuted()
    expect(getPreviewGain(useUiStore.getState())).toBeCloseTo(0.6)
    useUiStore.getState().setPreviewVolume(5)
    expect(useUiStore.getState().previewVolume).toBe(1)
  })
})

describe('welcome screen', () => {
  const recent = [
    { filePath: 'D:\\Projects\\Trip.zclip', name: 'Trip', updatedAt: '2026-10-01T10:00:00.000Z' },
    { filePath: 'D:\\Projects\\Demo.zclip', name: 'Demo', updatedAt: '2026-09-01T10:00:00.000Z' }
  ]

  test('opens and removes recent projects', () => {
    const onOpenRecentProject = vi.fn()
    const onRemoveRecentProject = vi.fn()
    render(
      <WelcomeScreen
        loading={false}
        recentProjects={recent}
        onOpenFiles={() => {}}
        onOpenProject={() => {}}
        onOpenRecentProject={onOpenRecentProject}
        onRemoveRecentProject={onRemoveRecentProject}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /^Trip/ }))
    expect(onOpenRecentProject).toHaveBeenCalledWith('D:\\Projects\\Trip.zclip')
    fireEvent.click(screen.getByRole('button', { name: '从最近项目中移除 Demo' }))
    expect(onRemoveRecentProject).toHaveBeenCalledWith('D:\\Projects\\Demo.zclip')
    expect(onOpenRecentProject).toHaveBeenCalledTimes(1)
  })

  test('shows the getting-started steps when there are no recent projects', () => {
    render(
      <WelcomeScreen loading={false} recentProjects={[]} onOpenFiles={() => {}} onOpenProject={() => {}}
        onOpenRecentProject={() => {}} onRemoveRecentProject={() => {}} />
    )
    expect(screen.getByRole('list')).toHaveTextContent('拖进来')
    expect(screen.queryByText('最近项目')).not.toBeInTheDocument()
  })

  test('formats relative times in both languages', () => {
    const now = Date.parse('2026-10-02T10:00:00.000Z')
    expect(formatRelativeTime('2026-10-01T10:00:00.000Z', 'en', now)).toBe('yesterday')
    expect(formatRelativeTime('2026-10-02T07:00:00.000Z', 'zh-CN', now)).toBe('3小时前')
    expect(formatRelativeTime('2026-10-02T09:59:50.000Z', 'en', now)).toBe('just now')
    expect(formatRelativeTime('not a date', 'en', now)).toBe('')
  })
})
