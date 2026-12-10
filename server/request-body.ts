export async function readBodyText(
  request: Request,
  maxBytes: number,
  tooLarge: () => Error,
  decoderOptions?: TextDecoderOptions,
): Promise<string> {
  const body = request.body;
  if (Number(request.headers.get('content-length')) > maxBytes) {
    void body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!body) return '';

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', decoderOptions).decode(Buffer.concat(chunks, size));
}
