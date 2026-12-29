export interface AbapGitZipFile {
  name: string;
  content: string;
}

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

const ABAPGIT_XML = `<?xml version="1.0" encoding="utf-8"?>
<abapGit version="v1.0.0">
 <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
   <DATA>
    <MASTER_LANGUAGE>E</MASTER_LANGUAGE>
    <STARTING_FOLDER>/src/</STARTING_FOLDER>
    <FOLDER_LOGIC>PREFIX</FOLDER_LOGIC>
   </DATA>
  </asx:values>
 </asx:abap>
</abapGit>
`;

export function normalizeAbapGitFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^src\//i, '');
  const base = cleaned.split('/').pop() || cleaned;
  const lower = base.toLowerCase();
  if (
    lower.includes('.clas.') ||
    lower.includes('.intf.') ||
    lower.includes('.tabl.') ||
    lower.includes('.ddls.') ||
    lower.includes('.bdef.') ||
    lower.includes('.dcls.') ||
    lower.includes('.ddlx.') ||
    lower.includes('.srvd.') ||
    lower.includes('.prog.')
  ) {
    return lower;
  }
  if (lower.endsWith('.asddls')) return lower.replace(/\.asddls$/, '.ddls.asddls');
  if (lower.endsWith('.asbdef')) return lower.replace(/\.asbdef$/, '.bdef.asbdef');
  if (lower.endsWith('.srvdsrv')) return lower.replace(/\.srvdsrv$/, '.srvd.srvdsrv');
  if (lower.endsWith('.assrvd')) return lower.replace(/\.assrvd$/, '.srvd.srvdsrv');
  if (lower.endsWith('.asdcls')) return lower.replace(/\.asdcls$/, '.dcls.asdcls');
  if (lower.endsWith('.asddlxs')) return lower.replace(/\.asddlxs$/, '.ddlx.asddlxs');
  if (lower.endsWith('.abap')) {
    const stem = lower.replace(/\.abap$/, '');
    return `${stem}.prog.abap`;
  }
  return lower;
}

/**
 * Generates a standards-compliant PKZIP archive containing `.abapgit.xml` and `src/<files>`
 * ready to import into SAP BTP ABAP Environment / S/4HANA Cloud via abapGit.
 */
export function buildAbapGitZipBytes(files: ReadonlyArray<AbapGitZipFile>): Uint8Array {
  const enc = new TextEncoder();
  const xmlBytes = enc.encode(ABAPGIT_XML);
  const entries: Array<{ pathBytes: Uint8Array; data: Uint8Array; crc: number }> = [
    {
      pathBytes: enc.encode('.abapgit.xml'),
      data: xmlBytes,
      crc: crc32(xmlBytes),
    },
    ...files.map((f) => {
      const data = enc.encode(f.content ?? '');
      return {
        pathBytes: enc.encode(`src/${normalizeAbapGitFilename(f.name)}`),
        data,
        crc: crc32(data),
      };
    }),
  ];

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
    view.setUint32(localOffset, 0x04034b50, true); // Local file header signature
    view.setUint16(localOffset + 4, 20, true); // Version needed
    view.setUint16(localOffset + 6, 0x0800, true); // UTF-8 flag
    view.setUint16(localOffset + 8, 0, true); // Store (0 = uncompressed)
    view.setUint16(localOffset + 10, 0, true);
    view.setUint16(localOffset + 12, 0x599b, true); // Date
    view.setUint32(localOffset + 14, e.crc, true);
    view.setUint32(localOffset + 18, e.data.length, true);
    view.setUint32(localOffset + 22, e.data.length, true);
    view.setUint16(localOffset + 26, e.pathBytes.length, true);
    view.setUint16(localOffset + 28, 0, true);
    out.set(e.pathBytes, localOffset + 30);
    out.set(e.data, localOffset + 30 + e.pathBytes.length);
    localOffset += 30 + e.pathBytes.length + e.data.length;
  }

  const centralStart = localOffset;
  let centralOffset = centralStart;

  entries.forEach((e, idx) => {
    view.setUint32(centralOffset, 0x02014b50, true); // Central directory signature
    view.setUint16(centralOffset + 4, 20, true);
    view.setUint16(centralOffset + 6, 20, true);
    view.setUint16(centralOffset + 8, 0x0800, true);
    view.setUint16(centralOffset + 10, 0, true);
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

  // End of central directory record (EOCD)
  view.setUint32(centralOffset, 0x06054b50, true);
  view.setUint16(centralOffset + 4, 0, true);
  view.setUint16(centralOffset + 6, 0, true);
  view.setUint16(centralOffset + 8, entries.length, true);
  view.setUint16(centralOffset + 10, entries.length, true);
  view.setUint32(centralOffset + 12, centralOffset - centralStart, true);
  view.setUint32(centralOffset + 16, centralStart, true);
  view.setUint16(centralOffset + 20, 0, true);

  return out;
}
