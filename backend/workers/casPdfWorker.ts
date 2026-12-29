import { parentPort } from 'worker_threads';
import {
  CasPdfFormatError,
  CasPdfPasswordError,
  parseCasPdfBuffer,
} from '../services/casPdfParser.ts';

interface WorkerRequest {
  id: number;
  pdfBytes: Uint8Array;
  password?: string;
}

if (parentPort) {
  parentPort.on('message', async (msg: WorkerRequest) => {
    const buf = Buffer.from(msg.pdfBytes.buffer, msg.pdfBytes.byteOffset, msg.pdfBytes.byteLength);
    try {
      const result = await parseCasPdfBuffer(buf, { password: msg.password });
      parentPort!.postMessage({ id: msg.id, ok: true, result });
    } catch (err: unknown) {
      if (err instanceof CasPdfPasswordError) {
        parentPort!.postMessage({
          id: msg.id,
          ok: false,
          errorKind: 'password',
          code: err.code,
          message: err.message,
        });
      } else if (err instanceof CasPdfFormatError) {
        parentPort!.postMessage({
          id: msg.id,
          ok: false,
          errorKind: 'format',
          code: err.code,
          message: err.message,
        });
      } else {
        parentPort!.postMessage({
          id: msg.id,
          ok: false,
          errorKind: 'internal',
          message: err instanceof Error ? err.message : 'Worker parse failure.',
        });
      }
    } finally {
      if (buf.buffer.byteLength > 0 && buf.byteLength > 0) {
        buf.fill(0);
      }
    }
  });
}
