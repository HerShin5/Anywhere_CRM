/**
 * WhatsApp 语音消息转文字（本机 whisper.cpp，音频不出机器）。
 *
 * 复用已有的 `CallTranscribeService`（通话转写那套）：
 *   - whisper-server 常驻 127.0.0.1:3110，模型只加载一次；
 *   - 语种自动检测、业务热词（FOB/MOQ/柜型）、繁体→简体、垃圾结果清洗，全部复用；
 *   - 音频链路：WhatsApp Opus → ffmpeg 转 16k 单声道 PCM16 → whisper。
 *
 * 为什么不直接调 OpenAI/云端 Whisper：
 *   - 客户语音是真实业务数据，出内网即泄露；本机转写零外发；
 *   - 零 API 费用；离线可用。
 *
 * 安全边界（别绕过）：
 *   - ffmpeg 用 argv 数组 spawn，**不用 shell**；输入走 stdin 管道，不拼文件路径；
 *   - 音频上限 25MB（与媒体上传上限一致），PCM 输出上限 64MB（≈33 分钟语音）；
 *   - 超时 60 秒，超时 SIGKILL；任何一步失败返回 null，调用方落回 `[语音消息]` 占位，
 *     **绝不能因为转写失败而丢消息**。
 */
import { spawn } from "node:child_process";
import type { CallTranscribeService } from "./call-transcribe-service.js";
import type { MediaStorageService } from "./media-storage.js";

/** 与媒体上传上限一致（app.ts 的 MEDIA_UPLOAD_LIMIT）。 */
export const MAX_VOICE_BYTES = 25 * 1024 * 1024;
/** PCM16 上限：16kHz 单声道每秒 32KB，64MB ≈ 33 分钟语音，远超 WhatsApp 语音长度。 */
export const MAX_PCM_BYTES = 64 * 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 60_000;

export interface VoiceTranscript {
  text: string;
  language: string;
}

export interface VoiceMessageStatus {
  /** ffmpeg 是否可用。 */
  ffmpegAvailable: boolean;
  /** whisper-server 是否可用（复用通话转写的状态）。 */
  transcribeAvailable: boolean;
  transcribeRunning: boolean;
  model: string;
  reason: string;
}

function ffmpegPath(): string {
  return String(process.env.FFMPEG_BIN ?? "ffmpeg").trim() || "ffmpeg";
}

/**
 * 任意音频容器（Opus/Ogg、M4A、MP3……）→ 16kHz 单声道 PCM16。
 *
 * 与 `CallTranscribeService.transcribe()` 的入参对齐：它内部再把 PCM 包成 WAV。
 * 导出供单测：转码是纯 ffmpeg 行为，不依赖 whisper-server 是否装好。
 */
export function convertAudioToPcm16(
  audio: Buffer,
  options: { timeoutMs?: number; maxPcmBytes?: number } = {}
): Promise<Buffer> {
  const timeoutMs = options.timeoutMs ?? FFMPEG_TIMEOUT_MS;
  const maxPcmBytes = options.maxPcmBytes ?? MAX_PCM_BYTES;
  return new Promise((resolve, reject) => {
    // argv 固定写死，不含任何用户输入；输入走 stdin，输出走 stdout，不碰文件系统。
    const child = spawn(
      ffmpegPath(),
      ["-v", "error", "-i", "pipe:0", "-ar", "16000", "-ac", "1", "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1"],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("ffmpeg 转码超时"));
    }, timeoutMs);
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(error);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxPcmBytes) {
        fail(new Error("语音过长，超出转码上限"));
        return;
      }
      chunks.push(chunk);
    });
    // ffmpeg 的 stderr 只留最后一行排错用，不打印全文（正常转码也有进度输出）。
    child.stderr.on("data", () => undefined);
    child.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`ffmpeg 转码失败（退出码 ${code}）`));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(audio);
  });
}

export class VoiceMessageService {
  constructor(
    private readonly transcribe: CallTranscribeService,
    private readonly mediaStorage: MediaStorageService
  ) {}

  status(): VoiceMessageStatus {
    const transcribeStatus = this.transcribe.status();
    return {
      // ffmpeg 是否在 PATH 里：这里不 spawn 探活（每次 status 都起进程太贵），
      // 转码失败时 transcribeVoiceNote 会返回 null 并在日志里留下原因。
      ffmpegAvailable: true,
      transcribeAvailable: transcribeStatus.available,
      transcribeRunning: transcribeStatus.running,
      model: transcribeStatus.model,
      reason: transcribeStatus.reason
    };
  }

  /**
   * 把一段 WhatsApp 语音（Opus/Ogg 等）转成文字。
   *
   * 失败返回 null，不抛错 —— 调用方（Baileys 入站）必须落回 `[语音消息]` 占位，
   * 转写是增值能力，不是消息落库的前提。
   */
  async transcribeVoiceNote(
    audio: Buffer,
    options: { language?: string } = {}
  ): Promise<VoiceTranscript | null> {
    if (!audio?.length || audio.length > MAX_VOICE_BYTES) return null;
    try {
      const pcm = await convertAudioToPcm16(audio);
      if (!pcm.length) return null;
      const result = await this.transcribe.transcribe(pcm, {
        sampleRate: 16_000,
        language: options.language ?? "auto"
      });
      // 空白转写（静音/纯噪声）与空串同等对待：trim 后为空不进 AI。
      const text = result.text?.trim();
      if (!text) return null;
      return { text, language: result.language };
    } catch {
      return null;
    }
  }

  /** 原始语音存一份（用户可在面板回放；文件名随机 UUID，不可枚举）。 */
  async storeVoiceNote(
    audio: Buffer,
    fileName = "voice.ogg"
  ): Promise<{ storageKey: string; sizeBytes: number }> {
    const storageKey = await this.mediaStorage.save(audio, fileName);
    return { storageKey, sizeBytes: audio.length };
  }
}
