// Only the response members these handlers touch, so the backend keeps no
// dependency on express types.
export interface SseResponse {
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
  on(event: 'close', listener: () => void): void;
  readonly writableEnded: boolean;
}

export interface SseStream {
  // One JSON object per `data:` line. Dropped once the response is finished.
  send(frame: unknown): void;
  close(): void;
  // Fires when the client goes away, so the work behind the stream can stop
  // instead of burning tokens until its deadline.
  readonly gone: AbortSignal;
}

// Idle comment frames keep intermediaries from timing out a run that is
// thinking rather than emitting.
const KEEPALIVE_MS = 15_000;

// Note for every route that uses this: Nest assigns a POST's status before the
// handler body runs, so the route still needs `@HttpCode(HttpStatus.OK)`.
// Taking the response over with `@Res()` does not opt out — `flushHeaders()`
// here commits whatever status Nest already set.
export function openSseStream(res: SseResponse): SseStream {
  res.setHeader('content-type', 'text/event-stream');
  // `no-transform` stops a proxy compressing — and therefore buffering — us.
  res.setHeader('cache-control', 'no-cache, no-transform');
  res.setHeader('connection', 'keep-alive');
  // nginx buffers proxied responses by default, which defeats the stream.
  res.setHeader('x-accel-buffering', 'no');
  res.flushHeaders();

  const gone = new AbortController();
  res.on('close', () => gone.abort());

  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(': keepalive\n\n');
  }, KEEPALIVE_MS);

  return {
    gone: gone.signal,
    send: (frame) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(frame)}\n\n`);
    },
    close: () => {
      clearInterval(keepalive);
      if (!res.writableEnded) res.end();
    },
  };
}
