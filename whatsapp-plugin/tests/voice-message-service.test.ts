/**
 * 语音消息转文字单测。
 *
 * 覆盖：
 *   1. ffmpeg 转码：Opus/Ogg → 16k 单声道 PCM16（用 ffmpeg 现场生成测试音频，不依赖外部文件）；
 *   2. 服务编排：转码成功后调 CallTranscribeService，返回文本与语种；
 *   3. 失败兜底：空音频、超大音频、损坏音频、转写抛错都返回 null（不抛错）。
 *
 * 注意：这里不装 whisper-server（CI/本机都不保证有模型），CallTranscribeService 用 mock 代替；
 * 真实端到端（whisper 出字）由人工在装好模型的机器上走一遍。
 */
import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_PCM_BYTES,
  MAX_VOICE_BYTES,
  VoiceMessageService,
  convertAudioToPcm16
} from "../src/server/services/voice-message-service.js";
import type { CallTranscribeService } from "../src/server/services/call-transcribe-service.js";
import type { MediaStorageService } from "../src/server/services/media-storage.js";

/** 用 ffmpeg 现场生成一段 1 秒 Opus/Ogg 测试音频（440Hz 正弦波）。 */
async function makeTestOgg(seconds = 1): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-v", "error",
      "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
      "-c:a", "libopus", "-b:a", "24k",
      "-f", "ogg", "pipe:1"
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`ffmpeg 生成测试音频失败（退出码 ${code}）`));
      else resolve(Buffer.concat(chunks));
    });
  });
}

function mockTranscribe(result: { text: string; language: string } | Error) {
  return {
    transcribe: vi.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
    status: vi.fn(() => ({ available: true, running: false, model: "small", modelPath: "", reason: "" }))
  } as unknown as CallTranscribeService;
}

function mockMediaStorage() {
  return {
    save: vi.fn(async (_buffer: Buffer, fileName: string) => `00000000-0000-4000-8000-000000000000${fileName.endsWith(".ogg") ? ".ogg" : ""}`)
  } as unknown as MediaStorageService;
}

describe("convertAudioToPcm16", () => {
  it("Opus/Ogg 转 16k 单声道 PCM16，长度符合 32000 字节/秒", async () => {
    const ogg = await makeTestOgg(1);
    expect(ogg.length).toBeGreaterThan(0);
    const pcm = await convertAudioToPcm16(ogg);
    expect(pcm.length).toBeGreaterThanOrEqual(30_000);
    expect(pcm.length).toBeLessThanOrEqual(34_000);
  });

  it("损坏的音频抛错，不返回脏数据", async () => {
    await expect(convertAudioToPcm16(Buffer.from("not audio at all"))).rejects.toThrow();
  });

  it("PCM 超出上限时拒绝", async () => {
    const ogg = await makeTestOgg(1);
    await expect(convertAudioToPcm16(ogg, { maxPcmBytes: 100 })).rejects.toThrow("超出转码上限");
  });
});

describe("VoiceMessageService", () => {
  it("转写成功返回文本与语种，并把 PCM 交给 CallTranscribeService", async () => {
    const transcribe = mockTranscribe({ text: "请问 FOB 深圳价多少？", language: "zh" });
    const service = new VoiceMessageService(transcribe, mockMediaStorage());
    const ogg = await makeTestOgg(1);
    const result = await service.transcribeVoiceNote(ogg);
    expect(result).toEqual({ text: "请问 FOB 深圳价多少？", language: "zh" });
    expect(transcribe.transcribe).toHaveBeenCalledOnce();
    const pcm = (transcribe.transcribe as ReturnType<typeof vi.fn>).mock.calls[0][0] as Buffer;
    expect(Buffer.isBuffer(pcm)).toBe(true);
    expect(pcm.length).toBeGreaterThan(0);
  });

  it("空音频直接返回 null，不调转写", async () => {
    const transcribe = mockTranscribe({ text: "x", language: "en" });
    const service = new VoiceMessageService(transcribe, mockMediaStorage());
    expect(await service.transcribeVoiceNote(Buffer.alloc(0))).toBeNull();
    expect(transcribe.transcribe).not.toHaveBeenCalled();
  });

  it("超过 25MB 的音频直接返回 null", async () => {
    const transcribe = mockTranscribe({ text: "x", language: "en" });
    const service = new VoiceMessageService(transcribe, mockMediaStorage());
    expect(await service.transcribeVoiceNote(Buffer.alloc(MAX_VOICE_BYTES + 1))).toBeNull();
    expect(transcribe.transcribe).not.toHaveBeenCalled();
  });

  it("转写结果为空串时返回 null（静音/纯噪声不进 AI）", async () => {
    const transcribe = mockTranscribe({ text: "   ", language: "" });
    const service = new VoiceMessageService(transcribe, mockMediaStorage());
    const ogg = await makeTestOgg(1);
    expect(await service.transcribeVoiceNote(ogg)).toBeNull();
  });

  it("whisper 抛错时返回 null，不把异常抛给调用方", async () => {
    const transcribe = mockTranscribe(new Error("whisper-server 没起来"));
    const service = new VoiceMessageService(transcribe, mockMediaStorage());
    const ogg = await makeTestOgg(1);
    expect(await service.transcribeVoiceNote(ogg)).toBeNull();
  });

  it("storeVoiceNote 存原始语音并返回存储键", async () => {
    const storage = mockMediaStorage();
    const service = new VoiceMessageService(mockTranscribe({ text: "x", language: "en" }), storage);
    const ogg = await makeTestOgg(1);
    const stored = await service.storeVoiceNote(ogg, "voice.ogg");
    expect(stored.sizeBytes).toBe(ogg.length);
    expect(stored.storageKey).toMatch(/^[a-f0-9-]{36}\.ogg$/);
    expect(storage.save).toHaveBeenCalledOnce();
  });

  it("MAX_PCM_BYTES 约 33 分钟语音，够用", () => {
    // 16kHz * 2 字节 * 60 秒 = 1.92MB/分钟
    expect(MAX_PCM_BYTES / (16_000 * 2 * 60)).toBeGreaterThan(30);
  });
});
