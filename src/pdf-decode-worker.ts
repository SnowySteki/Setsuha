// Off-thread worker that decodes raw binary PDF render packets into ImageBitmap
// objects so multi-megabyte zoom renders never block the main reader UI thread.

import { decodePdfRenderPacket, type DecodedRenderPacket } from "./pdf-packet";

interface DecodeRequest {
  id: number;
  raw: ArrayBuffer;
}

interface DecodeResponse {
  id: number;
  packet: DecodedRenderPacket | null;
  error?: string;
}

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<DecodeRequest>) => void) | null;
  postMessage: (message: DecodeResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = async (event: MessageEvent<DecodeRequest>): Promise<void> => {
  const { id, raw } = event.data;

  try {
    const packet = await decodePdfRenderPacket(raw);
    if (!packet) {
      workerScope.postMessage({ id, packet: null });
      return;
    }

    workerScope.postMessage({ id, packet }, [packet.bitmap]);
  } catch (err) {
    workerScope.postMessage({
      id,
      packet: null,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
