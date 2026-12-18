import type { WorkersAiBinding } from "./structured-model.js";

export const maxWavBytes = 480044;

// The firmware emits the canonical 44-byte PCM header. Validate all size
// fields before sending any samples to a paid external model.
export function validateWav(buffer: ArrayBuffer): string | undefined {
  if (buffer.byteLength > maxWavBytes) return "AUDIO_TOO_LARGE";
  if (buffer.byteLength <= 44 || buffer.byteLength % 2 !== 0) return "INVALID_AUDIO";
  const v = new DataView(buffer);
  if (v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x57415645 ||
      v.getUint32(12) !== 0x666d7420 || v.getUint32(36) !== 0x64617461 ||
      v.getUint32(4, true) !== buffer.byteLength - 8 || v.getUint32(16, true) !== 16 ||
      v.getUint16(20, true) !== 1 || v.getUint16(22, true) !== 1 ||
      v.getUint32(24, true) !== 16000 || v.getUint32(28, true) !== 32000 ||
      v.getUint16(32, true) !== 2 || v.getUint16(34, true) !== 16 ||
      v.getUint32(40, true) !== buffer.byteLength - 44) return "INVALID_AUDIO";
  return;
}

export function hasSignal(buffer: ArrayBuffer): boolean {
  const v = new DataView(buffer);
  const first = v.getInt16(44, true);
  for (let i = 46; i < buffer.byteLength; i += 2) {
    if (v.getInt16(i, true) !== first) return true;
  }
  return false;
}

export async function whisper(ai: WorkersAiBinding, model: string, wav: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(wav);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      ai.run(model, { audio: btoa(binary), task: "transcribe", language: "ja", vad_filter: true }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("ASR_TIMEOUT")), 20_000); }),
    ]);
    if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") {
      throw new Error("INVALID_ASR_RESPONSE");
    }
    return result.text.trim();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
