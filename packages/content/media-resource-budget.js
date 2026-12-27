import { Transform } from 'node:stream';

export const MAX_PUBLIC_MEDIA_BYTES = 25 * 1024 * 1024;

// Reserve worst-case response bytes, not an untrusted Content-Length. Hold
// reservations until response completion so slow consumers cannot accumulate
// fully buffered downloads after the upstream fetch has already finished.
export function createMediaResourceBudget({
  maxRequests = 8,
  maxBytes = 200 * 1024 * 1024,
  responseMaxBytes = MAX_PUBLIC_MEDIA_BYTES,
  deadlineMs = 60_000,
} = {}) {
  let active = 0;
  let reserved = 0;

  return {
    acquire(res) {
      if (active >= maxRequests || reserved + responseMaxBytes > maxBytes) return null;
      active++;
      reserved += responseMaxBytes;
      let released = false;
      let workDone = false;
      let responseDone = false;
      let streaming = false;
      let source;
      let bounded;
      let timer;
      const free = () => {
        if (released || !workDone || !responseDone) return;
        released = true;
        active--;
        reserved -= responseMaxBytes;
        clearTimeout(timer);
        res.removeListener?.('finish', finishResponse);
        res.removeListener?.('close', finishResponse);
        if (source && !source.readableEnded) source.destroy();
        if (bounded && !bounded.readableEnded) bounded.destroy();
      };
      const finishResponse = () => {
        responseDone = true;
        clearTimeout(timer);
        if (source && !source.readableEnded) source.destroy();
        if (bounded && !bounded.readableEnded) bounded.destroy();
        free();
      };
      const release = () => {
        workDone = true;
        if (!streaming) responseDone = true;
        free();
      };
      res.once?.('finish', finishResponse);
      res.once?.('close', finishResponse);
      timer = setTimeout(() => {
        res.destroy?.();
        finishResponse();
      }, deadlineMs);
      timer.unref?.();

      return {
        release,
        pipe(stream, response, onError) {
          streaming = true;
          if (released || responseDone || response.destroyed) { stream.destroy(); finishResponse(); return; }
          source = stream;
          let bytes = 0;
          bounded = new Transform({
            transform(chunk, encoding, callback) {
              bytes += Buffer.byteLength(chunk);
              if (bytes > responseMaxBytes) {
                callback(Object.assign(new Error('Media response too large'), { upstreamStatus: 413 }));
              } else callback(null, chunk);
            },
          });
          const failed = error => {
            try { onError(error); }
            finally {
              if (response.headersSent) response.destroy?.();
              finishResponse();
            }
          };
          source.once('error', failed);
          bounded.once('error', failed);
          source.pipe(bounded).pipe(response);
        },
      };
    },
    snapshot: () => ({ active, reserved }),
  };
}

// Shared by images and attachments in this process (including private media).
export const mediaResourceBudget = (globalThis[Symbol.for('ims.mediaResourceBudget')] ??= createMediaResourceBudget());
