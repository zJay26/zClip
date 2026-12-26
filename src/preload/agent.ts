import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_CHANNELS as C } from '../shared/types'
import type { AssistantRunRequest, AssistantRunResult, AssistantConnectionTestResult } from '../shared/agent-types'
import type { AgentActivityEvent, AgentCommandResult, AgentSettings, AgentSettingsUpdate, EditorCommand,
  FrameOptions, ExtractFramesResult, LoudnessOptions, LoudnessAnalysisResult, McpClientConfigs, McpServerStatus,
  TranscriptionEngineStatus, TranscriptionOptions, ClipTranscript, TranscriptSearchOptions, TranscriptSearchMatch,
  SceneOptions, SceneDetectionResult, SilenceOptions, SilenceDetectionResult } from '../shared/agent-types'

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> { return ipcRenderer.invoke(channel, ...args) }

export const transcriptApi = {
  pickTranscriptionBinary: () => invoke<string | null>(C.AGENT_PICK_TRANSCRIPTION_BINARY),
  pickTranscriptionModel: () => invoke<string | null>(C.AGENT_PICK_TRANSCRIPTION_MODEL),
  detectTranscriptionEngines: () => invoke<TranscriptionEngineStatus>(C.AGENT_DETECT_TRANSCRIPTION_ENGINES),
  transcribeMedia: (file: string, options?: TranscriptionOptions) => invoke<ClipTranscript>(C.AGENT_TRANSCRIBE_MEDIA, file, options),
  getCachedTranscript: (file: string) => invoke<ClipTranscript | null>(C.AGENT_GET_TRANSCRIPT, file),
  searchTranscript: (options: TranscriptSearchOptions) => invoke<TranscriptSearchMatch[]>(C.AGENT_SEARCH_TRANSCRIPT, options),
  importSubtitleFile: () => invoke<{ format: 'srt' | 'vtt'; content: string } | null>(C.SUBTITLE_IMPORT),
  exportSubtitleFile: (defaultName: string, srtContent: string) => invoke<string | null>(C.SUBTITLE_EXPORT, defaultName, srtContent)
}

export const agentApi = {
  runAssistantPrompt: (request: AssistantRunRequest) => invoke<AssistantRunResult>(C.AGENT_RUN_ASSISTANT, request),
  cancelAssistantPrompt: () => invoke<void>(C.AGENT_CANCEL_ASSISTANT),
  testAssistantConnection: () => invoke<AssistantConnectionTestResult>(C.AGENT_TEST_ASSISTANT),
  getSettings: () => invoke<AgentSettings>(C.AGENT_GET_SETTINGS),
  updateSettings: (patch: AgentSettingsUpdate) => invoke<AgentSettings>(C.AGENT_UPDATE_SETTINGS, patch),
  getMcpStatus: () => invoke<McpServerStatus>(C.AGENT_GET_MCP_STATUS),
  onMcpStatusChanged: (callback: (status: McpServerStatus) => void) => {
    const handler = (_event: IpcRendererEvent, status: McpServerStatus) => callback(status)
    ipcRenderer.on(C.AGENT_STATUS_CHANGED, handler)
    return () => { ipcRenderer.off(C.AGENT_STATUS_CHANGED, handler) }
  },
  rotateMcpToken: () => invoke<McpServerStatus>(C.AGENT_ROTATE_MCP_TOKEN),
  addAllowedDirectory: () => invoke<AgentSettings>(C.AGENT_ADD_ALLOWED_DIRECTORY),
  removeAllowedDirectory: (directory: string) => invoke<AgentSettings>(C.AGENT_REMOVE_ALLOWED_DIRECTORY, directory),
  getMcpClientConfigs: () => invoke<McpClientConfigs>(C.AGENT_GET_MCP_CLIENT_CONFIGS),
  copyMcpClientConfig: (client: keyof McpClientConfigs) => invoke<void>(C.AGENT_COPY_MCP_CLIENT_CONFIG, client),
  setAssistantApiKey: (key: string) => invoke<AgentSettings>(C.AGENT_SET_ASSISTANT_API_KEY, key),
  clearAssistantApiKey: () => invoke<AgentSettings>(C.AGENT_CLEAR_ASSISTANT_API_KEY),
  analyzeSilence: (file: string, options?: SilenceOptions) => invoke<SilenceDetectionResult>(C.AGENT_ANALYZE_SILENCE, file, options),
  analyzeLoudness: (file: string, options?: LoudnessOptions) => invoke<LoudnessAnalysisResult>(C.AGENT_ANALYZE_LOUDNESS, file, options),
  detectScenes: (file: string, options?: SceneOptions) => invoke<SceneDetectionResult>(C.AGENT_DETECT_SCENES, file, options),
  extractFrames: (file: string, options?: FrameOptions) => invoke<ExtractFramesResult>(C.AGENT_EXTRACT_FRAMES, file, options),
  onAgentCommandCancel: (callback: (requestId: string) => void) => {
    const handler = (_event: IpcRendererEvent, id: string) => callback(id)
    ipcRenderer.on(C.AGENT_COMMAND_CANCEL, handler)
    return () => { ipcRenderer.off(C.AGENT_COMMAND_CANCEL, handler) }
  },
  onAgentCommandRequest: (callback: (requestId: string, command: EditorCommand) => void) => {
    const handler = (_event: IpcRendererEvent, id: string, command: EditorCommand) => callback(id, command)
    ipcRenderer.on(C.AGENT_COMMAND_REQUEST, handler)
    return () => { ipcRenderer.off(C.AGENT_COMMAND_REQUEST, handler) }
  },
  sendAgentCommandResponse: (requestId: string, result: AgentCommandResult) => ipcRenderer.send(C.AGENT_COMMAND_RESPONSE, requestId, result),
  onAgentActivity: (callback: (event: AgentActivityEvent) => void) => {
    const handler = (_event: IpcRendererEvent, activity: AgentActivityEvent) => callback(activity)
    ipcRenderer.on(C.AGENT_ACTIVITY, handler)
    return () => { ipcRenderer.off(C.AGENT_ACTIVITY, handler) }
  }
}
