import { afterEach, describe, expect, it } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { getHostCacheDirOverride, opencodeProjectDir, setHostCacheDirOverride } from "../src/context/paths.js"
import { executeCursorImageSave } from "../src/image-save.js"
import { imageContentHash } from "../src/image-input.js"
import {
  clearPendingCursorImages,
  pendingCursorImageCount,
} from "../src/image-staging.js"
import {
  deliverContinuationResults,
  pump,
  pumpWithRecovery,
  resetTurnStateForTests,
  settleRunSavesForTests,
} from "../src/language-model.js"
import { resetToolRequestsListedSeenForTests } from "../src/parallel-step.js"
import { CURSOR_IMAGE_SAVE_TOOL } from "../src/protocol/generate-image.js"
import { decodeMessage, encodeMessage } from "../src/protocol/messages.js"
import {
  heldHistoryImageHashes,
  noteHistoryImagesSent,
  resetHeldHistoryImagesForTests,
  runHasHistoryImage,
  runHistoryImages,
} from "../src/protocol/sent-history-images.js"
import { toolsToDescriptors } from "../src/protocol/tools.js"
import { sessionManager, type Frame } from "../src/session.js"
import { CursorRunInterruptedError } from "../src/transport/connect.js"
import { sessionFixture } from "./session-fixture.js"

const HOST_SESSION = "ses_input_image"
const PNG_A = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1)
const PNG_B = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 2)

const tempDirs: string[] = []
let previousCache: string | undefined
let cacheOverridden = false

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cursor-input-image-"))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await settleRunSavesForTests()
  sessionManager.dispose()
  clearPendingCursorImages()
  resetToolRequestsListedSeenForTests()
  resetTurnStateForTests()
  resetHeldHistoryImagesForTests()
  if (cacheOverridden) setHostCacheDirOverride(previousCache)
  cacheOverridden = false
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function frame(message: Record<string, unknown>): Frame {
  return { flags: 0, payload: encodeMessage("AgentServerMessage", message) }
}

const ended = () => frame({ interaction_update: { turn_ended: {} } })
const checkpoint = (bytes: Uint8Array) => frame({ conversation_checkpoint_update: bytes })
const completed = (call_id: string) => frame({ interaction_update: { tool_call_completed: { call_id } } })
/** Cursor's copy of an input image, and a generated image's write, both name no call. */
const imageWrite = (id: number, data: Uint8Array, file = "/elsewhere/assets/cvs.png") => frame({
  exec_server_message: { id, write_args: { path: file, file_bytes: data } },
})
const generateImageStarted = (call_id: string) => frame({ interaction_update: { tool_call_started: {
  call_id, tool_call: { generate_image_tool_call: { args: { description: "a red fox in the snow" } } },
} } })

/**
 * A Run whose conversation holds `inputImages`, with `cursor_image_save`
 * advertised. `closeCleanly` ends its stream the way Cursor ends a finished Run;
 * after `endWithoutNotice`, the next write fails as on a stream Cursor ended
 * before the provider noticed.
 */
function imageRun(
  frames: Frame[],
  inputImages: readonly Uint8Array[] = [],
  sessionId = "input-image-run",
  workspace?: string,
) {
  if (!cacheOverridden) {
    previousCache = getHostCacheDirOverride()
    setHostCacheDirOverride(tempDir())
    cacheOverridden = true
  }
  workspace ??= tempDir()
  const writes: Uint8Array[] = []
  let closed = false
  let endedUnnoticed = false
  let terminal: ((event: { kind: "remote-clean-close" }) => void) | undefined
  const iterator: AsyncIterator<Frame> = {
    next: async () => {
      const value = frames.shift()
      return value ? { done: false, value } : { done: true, value: undefined }
    },
  }
  const tools = [{ name: CURSOR_IMAGE_SAVE_TOOL, description: "Save an image" }]
  const historyImages = runHistoryImages()
  noteHistoryImagesSent(historyImages, inputImages.map(imageContentHash), 0)
  const session = sessionFixture({
    sessionId, conversationId: "input-image-conversation", openCodeSessionId: HOST_SESSION,
    stream: {
      write(data) {
        if (endedUnnoticed) {
          closed = true
          throw new CursorRunInterruptedError("Cursor Run stream is no longer writable")
        }
        writes.push(data)
      },
      end() {}, destroy() {}, isClosed: () => closed,
      onTerminal: (listener) => {
        terminal = listener as typeof terminal
        return () => { terminal = undefined }
      },
      frames: () => ({ [Symbol.asyncIterator]: () => iterator }),
    },
    frames: iterator, pending: new Map(), displayToolCalls: new Map(),
    nextBridgedExecId: 900_000, blobs: new Map(), toolCatalog: tools,
    toolDescriptors: toolsToDescriptors(tools, "opencode"),
    requestContext: { env: { workspace_paths: [workspace] } },
    allowTools: true, pumpActive: false, heartbeat: null, historyImages,
    usageEstimate: { inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, reasoningTokens: 0 },
  })
  const closeCleanly = () => {
    closed = true
    terminal?.({ kind: "remote-clean-close" })
  }
  const endWithoutNotice = () => { endedUnnoticed = true }
  // Cursor's response has ended; the transport announces it a moment later.
  const endResponse = () => { closed = true }
  return {
    session, writes, frames, workspace, closeCleanly, endWithoutNotice, endResponse,
    assets: path.join(opencodeProjectDir(workspace), "assets"),
  }
}

const writeResults = (writes: readonly Uint8Array[]) => writes
  .map((bytes) => decodeMessage<any>("AgentClientMessage", bytes).exec_client_message?.write_result)
  .filter(Boolean)

function collect() {
  const parts: LanguageModelV3StreamPart[] = []
  const controller = {
    desiredSize: 1, close() {},
    enqueue(part: LanguageModelV3StreamPart) { parts.push(part) },
    error(error: unknown) { throw error },
  } as ReadableStreamDefaultController<LanguageModelV3StreamPart>
  return { parts, controller }
}

const ids = { textId: "text", reasoningId: "reasoning" }

const toolCalls = (parts: readonly LanguageModelV3StreamPart[]) =>
  parts.filter((part) => part.type === "tool-call")

/** Pump to the save step, answer it with `outcome`, and return the save call. */
async function saveStep(run: ReturnType<typeof imageRun>, execId: number, outcome: "saved" | "denied" | "failed") {
  const first = collect()
  await pump(run.session, first.controller, ids)
  const save = first.parts.find((part) => part.type === "tool-call")
  expect(save).toMatchObject({ toolName: CURSOR_IMAGE_SAVE_TOOL })
  const error = outcome === "denied" ? "permission denied" : outcome === "failed" ? "disk full" : undefined
  const metadata = run.session.pending.get(execId)?.resultMetadata
  expect(await deliverContinuationResults(run.session, [{
    sessionId: run.session.sessionId, execId, toolCallId: save!.type === "tool-call" ? save!.toolCallId : "",
    toolName: CURSOR_IMAGE_SAVE_TOOL, output: error ?? "Saved the image", ...(error ? { error } : {}),
  }])).toBe(run.session)
  return metadata
}

describe("Cursor's copies of a Run's input images", () => {
  it("are answered on Cursor's exec channel and dropped: no save, no file, no pending exec", async () => {
    const run = imageRun([imageWrite(1, PNG_A), ended()], [PNG_A])
    const step = collect()
    await pump(run.session, step.controller, ids)

    // Cursor is told the copy succeeded, at the path it asked for, as its own
    // client would answer; it never reads that result back.
    expect(writeResults(run.writes)).toMatchObject([{
      success: { path: "/elsewhere/assets/cvs.png", lines_created: 0, file_size: PNG_A.length },
    }])
    // Nothing reached OpenCode: the bytes were not staged, saved, or asked about.
    expect(toolCalls(step.parts)).toEqual([])
    expect(pendingCursorImageCount()).toBe(0)
    expect(run.session.pending.size).toBe(0)
    expect(fs.existsSync(run.assets)).toBe(false)
    // No host exec ran, so there is no result to acknowledge later.
    expect(run.session.unacknowledgedHostResults ?? []).toEqual([])
    expect(step.parts.find((part) => part.type === "finish")).toMatchObject({
      finishReason: { unified: "stop" },
    })
  })

  it("answers a whole burst without writing anything to disk", async () => {
    const images = Array.from({ length: 35 }, (_, i) => Uint8Array.of(...PNG_A.subarray(0, 8), i))
    const run = imageRun([
      ...images.map((data, i) => imageWrite(i + 1, data, `/elsewhere/assets/shot-${i}.png`)),
      ended(),
    ], images)
    const step = collect()
    await pump(run.session, step.controller, ids)

    expect(toolCalls(step.parts)).toEqual([])
    expect(writeResults(run.writes)).toHaveLength(35)
    expect(writeResults(run.writes).map((result: any) => result.success.path))
      .toEqual(images.map((_, i) => `/elsewhere/assets/shot-${i}.png`))
    expect(pendingCursorImageCount()).toBe(0)
    expect(fs.existsSync(run.assets)).toBe(false)
  })

  it("are answered without a reply once Cursor already ended the Run", async () => {
    const run = imageRun([imageWrite(1, PNG_A), ended()], [PNG_A])
    run.endResponse()
    const step = collect()
    await pump(run.session, step.controller, ids)
    expect(writeResults(run.writes)).toEqual([])
    expect(toolCalls(step.parts)).toEqual([])
    expect(pendingCursorImageCount()).toBe(0)
  })

  it("leave the Run's checkpoint eligible, since the answer is not a host result", async () => {
    const resume = Uint8Array.of(10, 2, 7, 7)
    const run = imageRun([imageWrite(1, PNG_A), checkpoint(resume), ended()], [PNG_A])
    await pump(run.session, collect().controller, ids)

    expect(run.session.resumeCheckpoint).toEqual(resume)
    // So the next Run skips the image and Cursor does not write it again.
    expect(heldHistoryImageHashes(HOST_SESSION, run.session.conversationId, resume))
      .toEqual(new Set([imageContentHash(PNG_A)]))
  })

  it("do not take a model's own write of the same bytes for a copy", async () => {
    const run = imageRun([frame({ exec_server_message: { id: 1, write_args: {
      path: "/elsewhere/assets/cvs.png", file_bytes: PNG_A, tool_call_id: "model-write",
    } } }), ended()], [PNG_A])
    const step = collect()
    await pump(run.session, step.controller, ids)
    expect(toolCalls(step.parts)).toMatchObject([{ toolName: CURSOR_IMAGE_SAVE_TOOL }])
    expect(writeResults(run.writes)).toEqual([])
  })

  it("do not take a generated image's write for a copy when its bytes happen to match", async () => {
    const run = imageRun([generateImageStarted("gen-1"), imageWrite(1, PNG_A), ended()], [PNG_A])
    const step = collect()
    await pump(run.session, step.controller, ids)
    expect(toolCalls(step.parts)).toMatchObject([{ toolName: CURSOR_IMAGE_SAVE_TOOL }])
    expect(writeResults(run.writes)).toEqual([])
  })
})

describe("a write that is not one of the Run's input images", () => {
  it("is still staged for the host to save, and its result waits for a completion", async () => {
    const later = Uint8Array.of(10, 2, 3, 3)
    const run = imageRun([imageWrite(1, PNG_B), checkpoint(later), ended()], [PNG_A])
    const metadata = await saveStep(run, 1, "saved")
    expect(metadata).toMatchObject({ path: path.join(run.assets, "cvs.png") })
    expect(run.session.unacknowledgedHostResults).toEqual([{ callId: undefined, afterFrame: expect.any(Number) }])
    await pump(run.session, collect().controller, ids)
    expect(run.session.resumeCheckpoint).toBeUndefined()
  })

  it("is saved where Cursor asked when that path is free", async () => {
    const run = imageRun([imageWrite(1, PNG_B), ended()])
    await saveStep(run, 1, "saved")
    const target = path.join(run.assets, "cvs.png")
    expect(writeResults(run.writes)).toMatchObject([{
      success: { path: target, lines_created: 0, file_size: PNG_B.length },
    }])
  })
})

describe("a generated image's write", () => {
  it.each([
    ["is acknowledged by its GenerateImage completion", true],
    ["refuses a checkpoint until its GenerateImage completes", false],
  ] as const)("%s", async (_name, completesFirst) => {
    const resume = Uint8Array.of(10, 2, 9, 9)
    const after = completesFirst ? [completed("gen-1"), checkpoint(resume)] : [checkpoint(resume), completed("gen-1")]
    const run = imageRun([generateImageStarted("gen-1"), imageWrite(1, PNG_B), ...after, ended()])
    const metadata = await saveStep(run, 1, "saved")
    expect(metadata).toMatchObject({ generateImageCallId: "gen-1" })
    expect(run.session.unacknowledgedHostResults).toEqual([{ callId: "gen-1", afterFrame: expect.any(Number) }])
    await pump(run.session, collect().controller, ids)
    expect(run.session.unacknowledgedHostResults).toEqual([])
    expect(run.session.resumeCheckpoint).toEqual(completesFirst ? resume : undefined)
  })

  it("is committed to disk by the save tool it emits", async () => {
    const run = imageRun([generateImageStarted("gen-1"), imageWrite(1, PNG_B), ended()])
    const step = collect()
    await pump(run.session, step.controller, ids)
    const save = toolCalls(step.parts)[0]
    expect(save).toMatchObject({ toolName: CURSOR_IMAGE_SAVE_TOOL })
    if (save?.type !== "tool-call") throw new Error("missing image save")
    await executeCursorImageSave(JSON.parse(save.input), {
      worktree: run.workspace, directory: run.workspace, ask: async () => {},
    })
    expect(fs.readFileSync(path.join(run.assets, "cvs.png"))).toEqual(Buffer.from(PNG_B))
  })

  it("stays uncorrelated while two GenerateImage calls are open", async () => {
    const run = imageRun([generateImageStarted("gen-1"), generateImageStarted("gen-2"), imageWrite(1, PNG_B), ended()])
    const metadata = await saveStep(run, 1, "saved")
    expect(metadata?.generateImageCallId).toBeUndefined()
    expect(run.session.unacknowledgedHostResults).toEqual([{ callId: undefined, afterFrame: expect.any(Number) }])
  })
})

describe("a Run resumed after a cut", () => {
  const unavailable = (): Frame => ({ flags: 0x02, payload: new TextEncoder().encode(JSON.stringify({ error: { code: "unavailable" } })) })

  it("confirms the images the cut Run sent, which the resumed checkpoint holds", async () => {
    const cutAt = Uint8Array.of(10, 2, 5, 5)
    const resumedEnd = Uint8Array.of(10, 2, 6, 6)
    const cut = imageRun([checkpoint(cutAt), frame({ interaction_update: { text_delta: { text: "partial" } } }), unavailable()], [PNG_A])
    const resumed = imageRun([checkpoint(resumedEnd), ended()], [], "input-image-resumed", cut.workspace)
    const recoveries: unknown[] = []
    await pumpWithRecovery({
      initialSession: cut.session,
      controller: collect().controller,
      retryPolicy: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      recover: async (recovery) => {
        recoveries.push(recovery)
        return resumed.session
      },
    })
    expect(recoveries).toEqual([{ kind: "resume", conversationId: cut.session.conversationId, checkpoint: cutAt }])
    expect(heldHistoryImageHashes(HOST_SESSION, resumed.session.conversationId, resumedEnd))
      .toEqual(new Set([imageContentHash(PNG_A)]))
  })

  it("carries only the images sent before the checkpoint it resumes", async () => {
    const cutAt = Uint8Array.of(10, 2, 7, 7)
    const resumedEnd = Uint8Array.of(10, 2, 8, 8)
    const cut = imageRun([checkpoint(cutAt), unavailable()], [])
    const resumed = imageRun([checkpoint(resumedEnd), ended()], [], "input-image-resumed", cut.workspace)
    await pumpWithRecovery({
      initialSession: cut.session,
      controller: collect().controller,
      retryPolicy: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      recover: async () => resumed.session,
    })
    expect(heldHistoryImageHashes(HOST_SESSION, resumed.session.conversationId, resumedEnd)).toBeUndefined()
  })
})

describe("runHasHistoryImage", () => {
  it("finds held, checkpointed and sent images", () => {
    const run = runHistoryImages(new Set(["held"]))
    run.checkpointed.push("checkpointed")
    noteHistoryImagesSent(run, ["sent"], 0)
    expect(["held", "checkpointed", "sent", "other"].map((hash) => runHasHistoryImage(run, hash)))
      .toEqual([true, true, true, false])
  })
})
