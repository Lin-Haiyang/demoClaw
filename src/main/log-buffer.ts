interface BufferedLog {
  level: string;
  message: string;
  ts: number;
}

const LOG_BUFFER_MAX = 500;
const buffer: BufferedLog[] = [];

export function pushLog(level: string, message: string): void {
  buffer.push({ level, message, ts: Date.now() });
  if (buffer.length > LOG_BUFFER_MAX) buffer.splice(0, buffer.length - LOG_BUFFER_MAX);
}

export function getLogBuffer(): BufferedLog[] {
  return buffer;
}

export function getRecentErrors(maxCount = 10): string[] {
  return buffer
    .filter((e) => e.level === "error")
    .slice(-maxCount)
    .map((e) => e.message);
}
