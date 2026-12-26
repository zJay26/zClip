// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isProjectData, sanitizeProjectForPersistence } from './project-validation'
import { DEFAULT_SUBTITLE_STYLE } from './subtitle-utils'
import type { MediaOperation, ProjectData, ProjectSettings } from './types'

function createDefaultOperations(duration: number): MediaOperation[] {
  return [
    { id: 'trim', type: 'trim', enabled: true, params: { startTime: 0, endTime: duration } },
    { id: 'speed', type: 'speed', enabled: true, params: { rate: 1 } }
  ]
}

function createDefaultProjectSettings(): ProjectSettings {
  return { canvas: { preset: 'source', width: 1920, height: 1080, backgroundColor: '#000000' } }
}

function project(): ProjectData {
  const mediaInfo = {
    duration: 5, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', audioCodec: 'aac',
    sampleRate: 48_000, fileSize: 100, filePath: 'C:\\clip.mp4', hasVideo: true, hasAudio: true,
    playbackPath: 'C:\\cache\\proxy.mp4', playbackIsProxy: true
  }
  return {
    schemaVersion: 1,
    savedAt: new Date(0).toISOString(),
    clips: [{ id: 'clip', groupId: 'group', filePath: mediaInfo.filePath, startTime: 0, duration: 5, track: 'video', trackIndex: 0, mediaInfo }],
    operationsByClip: { clip: createDefaultOperations(5) },
    linkedGroups: { group: true },
    videoTrackCount: 2,
    audioTrackCount: 2,
    currentTime: 0,
    projectSettings: createDefaultProjectSettings()
  }
}

describe('project validation', () => {
  const cue = { id: 'sub', startTime: 1, endTime: 3, text: '你好', clipId: 'clip', speaker: 'A',
    words: [{ text: '你', startTime: 1, endTime: 2, confidence: 1 }] }

  it('opens original v1 documents and persists sorted cues and a complete style under v1', () => {
    const legacy = project()
    expect(legacy.subtitles).toBeUndefined()
    expect(isProjectData(legacy)).toBe(true)
    expect(sanitizeProjectForPersistence(legacy)).toMatchObject({ schemaVersion: 1, subtitles: [], subtitleStyle: DEFAULT_SUBTITLE_STYLE })
    const earlier = { id: 'early', startTime: 0, endTime: 0.5, text: '先' }
    const value = { ...legacy, subtitles: [cue, earlier], subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE, fontColor: '#aBcDeF' } }
    expect(isProjectData(value)).toBe(true)
    const saved = sanitizeProjectForPersistence(value)
    expect(JSON.parse(JSON.stringify(saved))).toMatchObject({ schemaVersion: 1, subtitles: [earlier, cue], subtitleStyle: value.subtitleStyle })
    expect(isProjectData(saved)).toBe(true)
    expect(value.subtitles[0]).toBe(cue)
  })

  it.each([
    null, {}, [cue, cue], Array(20_001).fill(cue), [{ ...cue, id: ' ' }], [{ ...cue, startTime: -1 }],
    [{ ...cue, endTime: NaN }], [{ ...cue, endTime: Infinity }], [{ ...cue, endTime: 1 }],
    [{ ...cue, text: ' ' }], [{ ...cue, text: 'a'.repeat(2001) }], [{ ...cue, speaker: 2 }],
    [{ ...cue, words: [{}] }], [{ ...cue, words: Array(2001).fill(cue.words[0]) }],
    [{ ...cue, words: [{ ...cue.words[0], confidence: 1.01 }] }], [{ ...cue, words: [{ ...cue.words[0], startTime: 0 }] }],
    [{ ...cue, words: [{ ...cue.words[0], endTime: 1 }] }], [{ ...cue, words: [{ ...cue.words[0], endTime: 4 }] }]
  ].map(subtitles => ({ subtitles })))('rejects invalid cue or word data (#$#)', ({ subtitles }) => {
    expect(isProjectData({ ...project(), subtitles })).toBe(false)
  })

  it.each([
    { fontFamily: 'bad\nfont' }, { fontColor: '#fff' }, { outlineColor: '000000' }, { backgroundColor: '#12345678' },
    { fontSize: 11 }, { fontSize: 161 }, { outlineWidth: -1 }, { outlineWidth: 13 }, { backgroundOpacity: -1 },
    { backgroundOpacity: 101 }, { marginV: 401 }, { marginV: -1 }, { position: 'left' }
  ])('rejects invalid style %j', patch => {
    expect(isProjectData({ ...project(), subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE, ...patch } })).toBe(false)
  })
  it('accepts a valid project and strips ephemeral proxy paths', () => {
    const value = project()
    value.clips[0].embeddedAudioEnabled = false
    expect(isProjectData(value)).toBe(true)
    const sanitized = sanitizeProjectForPersistence(value)
    expect(sanitized.clips[0].mediaInfo.playbackPath).toBeUndefined()
    expect(sanitized.clips[0].embeddedAudioEnabled).toBe(false)
  })

  it('accepts legacy projects and adjacent subtitle cues; rejects malformed lanes', () => {
    const value = project()
    const a = { id: 'a', startTime: 0, endTime: 1, text: '第一行\nSecond line' }
    const b = { id: 'b', startTime: 1, endTime: 1.5, text: '100% {literal}' }
    expect(isProjectData(value)).toBe(true)
    expect(isProjectData({ ...value, subtitles: [a, b] })).toBe(true)
    for (const subtitles of [
      null, {}, [null], [a, a], [b, a], [a, { ...b, startTime: 0.99 }],
      [{ ...b, endTime: 1 }], [{ ...b, startTime: -1 }], [{ ...b, endTime: Infinity }],
      [{ ...a, text: ' ' }], [{ ...a, text: 'x\0y' }], [{ ...a, text: 'a'.repeat(501) }],
      Array(2001).fill(a)
    ]) expect(isProjectData({ ...value, subtitles })).toBe(false)
  })

  it('rejects invalid operation parameters and dangling references', () => {
    const value = project()
    value.operationsByClip.clip[1].params = { rate: 0 }
    expect(isProjectData(value)).toBe(false)
  })

  it('rejects malformed dates, unsupported media and mismatched track streams', () => {
    const invalidDate = project()
    invalidDate.savedAt = 'not-a-date'
    expect(isProjectData(invalidDate)).toBe(false)

    const unsupported = project()
    unsupported.clips[0].filePath = 'C:\\still.png'
    unsupported.clips[0].mediaInfo.filePath = unsupported.clips[0].filePath
    expect(isProjectData(unsupported)).toBe(false)

    const wrongStream = project()
    wrongStream.clips[0].mediaInfo.hasVideo = false
    expect(isProjectData(wrongStream)).toBe(false)
  })

  it('validates the type of enum fields without coercing JSON arrays to strings', () => {
    const value = project()
    expect(isProjectData({ ...value, clips: [{ ...value.clips[0], track: ['video'] }] })).toBe(false)
    const canvas = { ...value.projectSettings.canvas, preset: ['source'] }
    expect(isProjectData({ ...value, projectSettings: { canvas } })).toBe(false)
  })

  it('rejects duplicate operations and effects outside their clip bounds', () => {
    const duplicateOperation = project()
    duplicateOperation.operationsByClip.clip.push({
      ...duplicateOperation.operationsByClip.clip[1],
      id: 'another-speed'
    })
    expect(isProjectData(duplicateOperation)).toBe(false)

    const invalidFade = project()
    invalidFade.audioFades = [{
      id: 'fade', clipId: 'clip', kind: 'out', startOffset: 4, endOffset: 6
    }]
    expect(isProjectData(invalidFade)).toBe(false)
  })

  it('rejects a playhead beyond the effective timeline', () => {
    const value = project()
    value.currentTime = 6
    expect(isProjectData(value)).toBe(false)
  })

  it('accepts a late fade on a two-hour clip and enforces its actual end', () => {
    const value = project()
    value.clips[0].duration = value.clips[0].mediaInfo.duration = 7200
    value.operationsByClip.clip = createDefaultOperations(7200)
    value.audioFades = [{ id: 'fade', clipId: 'clip', kind: 'out', startOffset: 7199, endOffset: 7200 }]
    expect(isProjectData(value)).toBe(true)
    value.audioFades[0].endOffset++
    expect(isProjectData(value)).toBe(false)
  })

  it('requires numeric quarter-turns in media metadata and transforms', () => {
    const value = project()
    const transform = { id: 'position', type: 'transform', enabled: true,
      params: { fit: 'contain', scale: 1, x: 0, y: 0, rotation: 90, opacity: 100, flipX: false, flipY: false } } as const
    value.operationsByClip.clip.push(transform)
    value.clips[0].mediaInfo.rotation = 90
    expect(isProjectData(value)).toBe(true)
    for (const rotation of [null, '90']) {
      expect(isProjectData({ ...value, clips: [{ ...value.clips[0], mediaInfo: { ...value.clips[0].mediaInfo, rotation } }] })).toBe(false)
      expect(isProjectData({ ...value, operationsByClip: { clip: [{ ...transform, params: { ...transform.params, rotation } }] } })).toBe(false)
    }
  })

  it('bounds and validates linked-group metadata', () => {
    const invalidId = project()
    invalidId.linkedGroups['bad\u0000group'] = true
    expect(isProjectData(invalidId)).toBe(false)

    const oversized = project()
    oversized.linkedGroups = Object.fromEntries(
      Array.from({ length: 20_001 }, (_, index) => [`group-${index}`, true])
    )
    expect(isProjectData(oversized)).toBe(false)
  })
})
