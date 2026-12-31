import type { SourceFile } from '../types/playground';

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

/**
 * File picker `accept` list covering all 13 ABAP File Format (AFF) object types
 * (CLAS, INTF, DDLS, BDEF, DDLX, DCLS, SRVD, SRVB, TABL, STRU, DTEL, DOMA, MSAG) plus abapGit `.zip`.
 */
export const AFF_FILE_ACCEPT = [
  '.abap',
  '.asddls',
  '.ddls',
  '.acds',
  '.asbdef',
  '.bdef',
  '.asdcls',
  '.dcls',
  '.dcl',
  '.asddlx',
  '.asddlxs',
  '.ddlx',
  '.assrvd',
  '.srvdsrv',
  '.srvd',
  '.astabl',
  '.tabl',
  '.asstru',
  '.stru',
  '.json',
  '.xml',
  '.zip',
].join(',');

const SUPPORTED_AFF_MARKERS = [
  '.clas.',
  '.intf.',
  '.tabl.',
  '.stru.',
  '.dtel.',
  '.doma.',
  '.msag.',
  '.srvb.',
  '.ddls.',
  '.bdef.',
  '.dcls.',
  '.ddlx.',
  '.srvd.',
];

export function normalizeAbapGitFilename(name: string): string {
  const lower = name.trim().toLowerCase();
  if (SUPPORTED_AFF_MARKERS.some((m) => lower.includes(m))) {
    return lower;
  }
  if (lower.endsWith('.asddls')) return lower.replace(/\.asddls$/, '.ddls.asddls');
  if (lower.endsWith('.asbdef')) return lower.replace(/\.asbdef$/, '.bdef.asbdef');
  if (lower.endsWith('.srvdsrv')) return lower.replace(/\.srvdsrv$/, '.srvd.srvdsrv');
  if (lower.endsWith('.assrvd')) return lower.replace(/\.assrvd$/, '.srvd.srvdsrv');
  if (lower.endsWith('.asdcls')) return lower.replace(/\.asdcls$/, '.dcls.asdcls');
  if (lower.endsWith('.asddlxs')) return lower.replace(/\.asddlxs$/, '.ddlx.asddlxs');
  if (lower.endsWith('.asddlx')) return lower.replace(/\.asddlx$/, '.ddlx.asddlx');
  if (lower.endsWith('.astabl')) return lower.replace(/\.astabl$/, '.tabl.abap');
  if (lower.endsWith('.asstru')) return lower.replace(/\.asstru$/, '.stru.abap');
  if (lower.endsWith('.dtel')) return `${lower}.json`;
  if (lower.endsWith('.doma')) return `${lower}.json`;
  if (lower.endsWith('.msag')) return `${lower}.json`;
  if (lower.endsWith('.srvb')) return `${lower}.json`;
  if (lower.endsWith('.abap')) {
    const stem = lower.replace(/\.abap$/, '');
    return `${stem}.prog.abap`;
  }
  return lower;
}

export function isImportableAffFilename(name: string): boolean {
  const low = name.trim().toLowerCase();
  if (!low || low.endsWith('/')) return false;
  if (low === '.abapgit.xml' || low.endsWith('/.abapgit.xml')) return false;
  if (low.startsWith('__macosx/') || low.includes('/__macosx/')) return false;
  const base = low.split('/').pop() || low;
  if (base.startsWith('.')) return false;
  if (
    SUPPORTED_AFF_MARKERS.some((m) => base.includes(m)) ||
    base.endsWith('.abap') ||
    base.endsWith('.asddls') ||
    base.endsWith('.ddls') ||
    base.endsWith('.acds') ||
    base.endsWith('.asbdef') ||
    base.endsWith('.bdef') ||
    base.endsWith('.asdcls') ||
    base.endsWith('.dcls') ||
    base.endsWith('.dcl') ||
    base.endsWith('.asddlx') ||
    base.endsWith('.asddlxs') ||
    base.endsWith('.ddlx') ||
    base.endsWith('.assrvd') ||
    base.endsWith('.srvdsrv') ||
    base.endsWith('.srvd') ||
    base.endsWith('.astabl') ||
    base.endsWith('.tabl') ||
    base.endsWith('.asstru') ||
    base.endsWith('.stru')
  ) {
    // Skip auxiliary abapGit XML metadata files for CLAS/INTF when main .abap exists,
    // while keeping AFF JSON definitions (.dtel.json, .doma.json, .msag.json, .srvb.json, etc.)
    if (base.endsWith('.clas.xml') || base.endsWith('.intf.xml') || base.endsWith('.prog.xml')) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Generates a standards-compliant PKZIP archive containing `.abapgit.xml` and `src/<files>`
 * ready to import into SAP BTP ABAP Environment / S/4HANA Cloud via abapGit.
 */
export function buildAbapGitZipBytes(files: SourceFile[]): Uint8Array {
  const enc = new TextEncoder();
  const entries: Array<{ pathBytes: Uint8Array; data: Uint8Array; crc: number }> = [
    {
      pathBytes: enc.encode('.abapgit.xml'),
      data: enc.encode(ABAPGIT_XML),
      crc: crc32(enc.encode(ABAPGIT_XML)),
    },
    ...files.map((f) => {
      const data = enc.encode(f.content);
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

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error(
      'This browser/runtime does not support DecompressionStream("deflate-raw") for compressed ZIP entries.'
    );
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  void writer.write(compressed as unknown as BufferSource);
  void writer.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

function stripZipEntryPrefix(rawPath: string): string {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  // Extract base filename while flattening abapGit folder hierarchies (`src/...`, `repo-main/src/...`)
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean;
}

/**
 * Pure-JS abapGit / PKZIP importer reading Stored (method 0) and Deflate (method 8)
 * entries using standard `DecompressionStream('deflate-raw')` with zero external dependencies.
 */
export async function importAbapGitZip(bytes: Uint8Array): Promise<SourceFile[]> {
  if (bytes.byteLength < 22) {
    throw new Error('Invalid ZIP archive: file is too short.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8');

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail
  let eocdOffset = -1;
  const minEocd = Math.max(0, bytes.byteLength - 65557);
  for (let i = bytes.byteLength - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  interface ZipEntryMeta {
    rawName: string;
    method: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }

  const metas: ZipEntryMeta[] = [];

  if (eocdOffset >= 0) {
    const entryCount = view.getUint16(eocdOffset + 10, true);
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    for (let idx = 0; idx < entryCount; idx++) {
      if (cdOffset + 46 > bytes.byteLength) break;
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOffset + 10, true);
      const compressedSize = view.getUint32(cdOffset + 20, true);
      const uncompressedSize = view.getUint32(cdOffset + 24, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localHeaderOffset = view.getUint32(cdOffset + 42, true);
      const rawName = dec.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      metas.push({ rawName, method, compressedSize, uncompressedSize, localHeaderOffset });
      cdOffset += 46 + nameLen + extraLen + commentLen;
    }
  } else {
    // Fallback: sequential Local File Header scan (for minimal/streamed zips without EOCD)
    let off = 0;
    while (off + 30 <= bytes.byteLength && view.getUint32(off, true) === 0x04034b50) {
      const method = view.getUint16(off + 8, true);
      const compressedSize = view.getUint32(off + 18, true);
      const uncompressedSize = view.getUint32(off + 22, true);
      const nameLen = view.getUint16(off + 26, true);
      const extraLen = view.getUint16(off + 28, true);
      const rawName = dec.decode(bytes.subarray(off + 30, off + 30 + nameLen));
      metas.push({ rawName, method, compressedSize, uncompressedSize, localHeaderOffset: off });
      off += 30 + nameLen + extraLen + compressedSize;
    }
  }

  if (metas.length === 0) {
    throw new Error('ZIP archive contains no readable PKZIP entries.');
  }

  const imported: SourceFile[] = [];
  const seenNames = new Set<string>();

  for (const m of metas) {
    if (!isImportableAffFilename(m.rawName)) continue;
    const lh = m.localHeaderOffset;
    if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== 0x04034b50) {
      continue;
    }
    const lhNameLen = view.getUint16(lh + 26, true);
    const lhExtraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + m.compressedSize;
    if (dataEnd > bytes.byteLength) continue;

    const rawSlice = bytes.subarray(dataStart, dataEnd);
    let plainBytes: Uint8Array;
    if (m.method === 0) {
      plainBytes = rawSlice;
    } else if (m.method === 8) {
      plainBytes = await inflateRaw(rawSlice);
    } else {
      continue; // Skip unsupported exotic ZIP compression methods gracefully
    }

    const fileName = stripZipEntryPrefix(m.rawName);
    if (!fileName || seenNames.has(fileName.toLowerCase())) continue;
    seenNames.add(fileName.toLowerCase());
    imported.push({
      name: fileName,
      content: dec.decode(plainBytes),
    });
  }

  return imported;
}
