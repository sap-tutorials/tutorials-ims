import type { RuntimeMode, SourceFile } from '../types/platform';

// Precomputed IEEE 802.3 CRC-32 table for valid PKZIP archives
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sanitizeArchivePath(rawName: string): string {
  return rawName
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.\.\//g, '')
    .trim();
}

function buildReadmeContent(title: string, runtime: RuntimeMode): string {
  const runtimeLabel =
    runtime === 'cap'
      ? 'SAP Cloud Application Programming Model (CAP Node.js)'
      : runtime === 'python'
      ? 'Python + SAP HANA Cloud & SAP AI Core'
      : runtime === 'platform'
      ? 'SAP Business AI Platform Simulator (Cloud Foundry / MTA)'
      : 'SAP Business AI Platform Full Virtual Mesh';

  return `# ${title}

Exported from **SAP Business AI Platform Playground** (\`developers.sap.com/platform-playground\`).

- **Runtime:** ${runtimeLabel}
- **Next steps in SAP Business Application Studio / VS Code:**
  1. Unzip this archive into a fresh project folder.
  2. For CAP projects: run \`npm install && cds watch\`.
  3. For Python AI projects: create a virtual environment and install \`generative-ai-hub-sdk hdbcli hana-ml cfenv\`.
  4. For MTA projects: run \`mbt build && cf deploy mta_archives/*.mtar\`.
`;
}

/**
 * Pure TypeScript zero-dependency store-mode (method 0) PKZIP archive generator.
 * Preserves relative folder paths (`db/schema.cds`, `srv/cat-service.js`, `mta.yaml`, etc.)
 * so learners can import directly into SAP Business Application Studio or VS Code.
 */
export function buildProjectZipBytes(
  files: SourceFile[],
  options?: { title?: string; runtime?: RuntimeMode; includeReadme?: boolean }
): Uint8Array {
  const enc = new TextEncoder();
  const entries: Array<{ pathBytes: Uint8Array; data: Uint8Array; crc: number }> = [];
  const seen = new Set<string>();

  for (const f of files) {
    const cleanPath = sanitizeArchivePath(f.name);
    if (!cleanPath || seen.has(cleanPath.toLowerCase())) continue;
    seen.add(cleanPath.toLowerCase());
    const data = enc.encode(f.content);
    entries.push({
      pathBytes: enc.encode(cleanPath),
      data,
      crc: crc32(data),
    });
  }

  if (options?.includeReadme !== false && !seen.has('readme.md')) {
    const readmeData = enc.encode(
      buildReadmeContent(options?.title || 'SAP Business AI Platform Project', options?.runtime || 'cap')
    );
    entries.push({
      pathBytes: enc.encode('README.md'),
      data: readmeData,
      crc: crc32(readmeData),
    });
  }

  let localTotal = 0;
  let centralTotal = 0;
  for (const e of entries) {
    localTotal += 30 + e.pathBytes.length + e.data.length;
    centralTotal += 46 + e.pathBytes.length;
  }

  const out = new Uint8Array(localTotal + centralTotal + 22);
  const view = new DataView(out.buffer);
  let localOffset = 0;
  const offsets: number[] = [];

  for (const e of entries) {
    offsets.push(localOffset);
    view.setUint32(localOffset, 0x04034b50, true); // PK\x03\x04 Local file header
    view.setUint16(localOffset + 4, 20, true); // Version needed: 2.0
    view.setUint16(localOffset + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(localOffset + 8, 0, true); // Compression: 0 (Store)
    view.setUint16(localOffset + 10, 0, true); // Mod time
    view.setUint16(localOffset + 12, 0x599b, true); // Mod date
    view.setUint32(localOffset + 14, e.crc, true);
    view.setUint32(localOffset + 18, e.data.length, true);
    view.setUint32(localOffset + 22, e.data.length, true);
    view.setUint16(localOffset + 26, e.pathBytes.length, true);
    view.setUint16(localOffset + 28, 0, true); // Extra field length
    out.set(e.pathBytes, localOffset + 30);
    out.set(e.data, localOffset + 30 + e.pathBytes.length);
    localOffset += 30 + e.pathBytes.length + e.data.length;
  }

  const centralStart = localOffset;
  let centralOffset = centralStart;

  entries.forEach((e, idx) => {
    view.setUint32(centralOffset, 0x02014b50, true); // PK\x01\x02 Central directory header
    view.setUint16(centralOffset + 4, 20, true); // Version made by
    view.setUint16(centralOffset + 6, 20, true); // Version needed
    view.setUint16(centralOffset + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(centralOffset + 10, 0, true); // Store
    view.setUint16(centralOffset + 12, 0, true);
    view.setUint16(centralOffset + 14, 0x599b, true);
    view.setUint32(centralOffset + 16, e.crc, true);
    view.setUint32(centralOffset + 20, e.data.length, true);
    view.setUint32(centralOffset + 24, e.data.length, true);
    view.setUint16(centralOffset + 28, e.pathBytes.length, true);
    view.setUint16(centralOffset + 30, 0, true);
    view.setUint16(centralOffset + 32, 0, true);
    view.setUint16(centralOffset + 34, 0, true);
    view.setUint16(centralOffset + 36, 0, true);
    view.setUint32(centralOffset + 38, 0, true);
    view.setUint32(centralOffset + 42, offsets[idx], true);
    out.set(e.pathBytes, centralOffset + 46);
    centralOffset += 46 + e.pathBytes.length;
  });

  // End of Central Directory (EOCD) record
  view.setUint32(centralOffset, 0x06054b50, true); // PK\x05\x06
  view.setUint16(centralOffset + 4, 0, true);
  view.setUint16(centralOffset + 6, 0, true);
  view.setUint16(centralOffset + 8, entries.length, true);
  view.setUint16(centralOffset + 10, entries.length, true);
  view.setUint32(centralOffset + 12, centralOffset - centralStart, true);
  view.setUint32(centralOffset + 16, centralStart, true);
  view.setUint16(centralOffset + 20, 0, true);

  return out;
}

export function triggerZipDownload(bytes: Uint8Array, fileName: string): void {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.zip') ? fileName : `${fileName}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
