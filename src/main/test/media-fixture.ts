import { execFileSync } from 'node:child_process'
import path from 'node:path'
import type { AgentClipSummary } from '../../shared/agent-types'
import { ffmpegPath } from '../services/ffmpeg'

/** Three seconds of lossless audio, silent in the middle. Black switches to white at 1.5s. */
export function makeMediaFixture(directory: string) {
  const filePath = path.join(directory, 'scene and tone.mkv')
  execFileSync(ffmpegPath, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=black:s=160x96:r=10:d=1.5[b];color=white:s=160x96:r=10:d=1.5[w];[b][w]concat=n=2:v=1:a=0',
    '-f', 'lavfi', '-i', "sine=frequency=440:duration=3,volume=0:enable='between(t,1,2)'",
    '-c:a', 'pcm_s16le', '-c:v', 'ffv1', filePath], { windowsHide: true, timeout: 20000 })
  return filePath
}

export function fixtureClip(filePath: string): AgentClipSummary {
  return { id: 'clip-1', groupId: 'group-1', filePath, fileName: path.basename(filePath), track: 'video', trackIndex: 0,
    startTime: 10, timelineEnd: 11, visibleDuration: 1, mediaDuration: 3, trimStart: 0.5, trimEnd: 2.5, speedRate: 2,
    linked: true, embeddedAudioEnabled: true, hasVideo: true, hasAudio: true, width: 160, height: 96, fps: 10, operationsSummary: [] }
}
