/**
 * CleanMeta Engine — Zero-dependency binary metadata inspector & surgical cleaner
 * Supports JPEG, PNG, and WebP entirely client-side with zero pixel re-encoding.
 *
 * Modes:
 *  - 'smart': Strips AI detection & provenance metadata (C2PA/JUMBF, XMP, IPTC/Photoshop IRB,
 *             PNG text chunks, EXIF Software/ProcessingSoftware/MakerNote/AI comments) while
 *             preserving authentic camera EXIF (Make, Model, Lens, Exposure, ISO, Date Taken, Orientation).
 *  - 'full':  Strips all metadata (EXIF, XMP, IPTC, C2PA, GPS, comments), keeping only pixels & ICC color profile.
 */

const AI_KEYWORDS = [
  'trainedalgorithmicmedia',
  'compositewithtrainedalgorithmicmedia',
  'algorithmicmedia',
  'compositesynthetic',
  'digitalsourcetype',
  'c2pa',
  'jumbf',
  'content credentials',
  'firefly',
  'generative fill',
  'generative expand',
  'photoshop',
  'lightroom',
  'adobe',
  'midjourney',
  'dall-e',
  'dalle',
  'openai',
  'stable diffusion',
  'comfyui',
  'automatic1111',
  'imagen',
  'gemini',
  'synthid',
  'meta ai',
  'flux',
  'leonardo',
  'snapseed',
  'magic editor',
  'galaxy ai',
  'ai generated',
  'ai-generated',
  'artificial intelligence',
  'prompt:'
];

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });
const LATIN1_DECODER = new TextDecoder('latin1', { fatal: false });
const TEXT_ENCODER = new TextEncoder();

// TIFF data type sizes in bytes
const TIFF_TYPE_SIZE = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8 // DOUBLE
};

// Tags to always strip from IFD0 in Smart AI Clean mode
const SMART_STRIP_IFD0_TAGS = new Set([
  0x000b, // ProcessingSoftware
  0x0131, // Software (e.g. Adobe Photoshop, Snapseed, Midjourney, Google)
  0x013c, // HostComputer
  0x02bc, // XMLPacket (embedded XMP inside TIFF/EXIF)
  0x83bb, // IPTC-NAA (embedded IPTC inside TIFF/EXIF)
  0x8649, // PhotoshopSettings (embedded IRB inside TIFF/EXIF)
  0x9c9c, // XPComment
  0x9c9f  // XPSubject
]);

// Tags to always strip from ExifIFD in Smart AI Clean mode
const SMART_STRIP_EXIF_TAGS = new Set([
  0x927c // MakerNote (invalidated by offset rebuilds & often hides vendor AI edit flags)
]);

const IFD0_TAG_NAMES = {
  0x000b: 'ProcessingSoftware',
  0x010e: 'ImageDescription',
  0x010f: 'Camera Make',
  0x0110: 'Camera Model',
  0x0112: 'Orientation',
  0x0131: 'Software',
  0x0132: 'Date Modified',
  0x013b: 'Artist',
  0x013c: 'HostComputer',
  0x8298: 'Copyright'
};

const EXIF_TAG_NAMES = {
  0x829a: 'Exposure Time',
  0x829d: 'Aperture (F-Number)',
  0x8827: 'ISO',
  0x9003: 'Date Taken',
  0x9004: 'Date Digitized',
  0x920a: 'Focal Length',
  0x9286: 'UserComment',
  0xa405: 'Focal Length (35mm)',
  0xa433: 'Lens Make',
  0xa434: 'Lens Model'
};

// Precompute CRC32 table for PNG chunk rewriting
const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[n] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function containsAiKeyword(text) {
  if (!text) return false;
  const lower = String(text).toLowerCase();
  return AI_KEYWORDS.some((kw) => lower.includes(kw));
}

function extractMatchingKeywords(text) {
  if (!text) return [];
  const lower = String(text).toLowerCase();
  const hits = [];
  for (const kw of AI_KEYWORDS) {
    if (lower.includes(kw)) hits.push(kw);
  }
  return hits;
}

function matchAscii(bytes, offset, str) {
  if (offset + str.length > bytes.length) return false;
  for (let i = 0; i < str.length; i++) {
    if (bytes[offset + i] !== str.charCodeAt(i)) return false;
  }
  return true;
}

function readAscii(bytes, offset, length) {
  let end = Math.min(bytes.length, offset + length);
  while (end > offset && bytes[end - 1] === 0) end--;
  return LATIN1_DECODER.decode(bytes.subarray(offset, end)).trim();
}

function concatUint8Arrays(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

export function detectFormat(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    matchAscii(bytes, 0, 'RIFF') &&
    matchAscii(bytes, 8, 'WEBP')
  ) {
    return 'webp';
  }
  return 'unknown';
}

/* ==========================================================================
   TIFF / EXIF PARSER & SURGICAL REBUILDER
   ========================================================================== */

function parseIfdEntries(view, bytes, ifdOffset, littleEndian) {
  if (ifdOffset <= 0 || ifdOffset + 2 > bytes.length) return [];
  const count = view.getUint16(ifdOffset, littleEndian);
  const entries = [];
  let cursor = ifdOffset + 2;

  for (let i = 0; i < count; i++) {
    if (cursor + 12 > bytes.length) break;
    const tag = view.getUint16(cursor, littleEndian);
    const type = view.getUint16(cursor + 2, littleEndian);
    const valueCount = view.getUint32(cursor + 4, littleEndian);
    const typeSize = TIFF_TYPE_SIZE[type] || 1;
    const byteLength = valueCount * typeSize;

    let rawBytes;
    if (byteLength <= 4) {
      rawBytes = bytes.slice(cursor + 8, cursor + 8 + byteLength);
    } else {
      const valueOffset = view.getUint32(cursor + 8, littleEndian);
      if (valueOffset + byteLength <= bytes.length) {
        rawBytes = bytes.slice(valueOffset, valueOffset + byteLength);
      } else {
        cursor += 12;
        continue;
      }
    }

    entries.push({ tag, type, count: valueCount, rawBytes, littleEndian });
    cursor += 12;
  }

  return entries;
}

function decodeEntryValue(entry) {
  const { type, count, rawBytes, littleEndian } = entry;
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

  if (type === 2) {
    return readAscii(rawBytes, 0, rawBytes.length);
  }
  if (type === 3 && count >= 1 && rawBytes.length >= 2) {
    return view.getUint16(0, littleEndian);
  }
  if (type === 4 && count >= 1 && rawBytes.length >= 4) {
    return view.getUint32(0, littleEndian);
  }
  if (type === 5 && count >= 1 && rawBytes.length >= 8) {
    const num = view.getUint32(0, littleEndian);
    const den = view.getUint32(4, littleEndian);
    if (den === 0) return '0';
    return { num, den, value: num / den };
  }
  if (type === 7) {
    // UNDEFINED (e.g., UserComment starts with 8-byte encoding prefix)
    if (rawBytes.length > 8 && matchAscii(rawBytes, 0, 'ASCII')) {
      return readAscii(rawBytes, 8, rawBytes.length - 8);
    }
    return TEXT_DECODER.decode(rawBytes).replace(/\0/g, '').trim();
  }
  return null;
}

function formatCameraValue(tag, decoded) {
  if (decoded === null || decoded === undefined) return '';
  if (tag === 0x829a && typeof decoded === 'object') {
    if (decoded.value >= 1) return `${decoded.value.toFixed(1)}s`;
    if (decoded.num > 0) return `1/${Math.round(decoded.den / decoded.num)}s`;
  }
  if (tag === 0x829d && typeof decoded === 'object') {
    return `f/${Number(decoded.value.toFixed(1))}`;
  }
  if (tag === 0x920a && typeof decoded === 'object') {
    return `${Number(decoded.value.toFixed(1))}mm`;
  }
  if (tag === 0xa405) return `${decoded}mm`;
  if (tag === 0x8827) return `ISO ${decoded}`;
  return String(decoded);
}

function convertEntryEndianness(entry) {
  // Convert rawBytes from big-endian to little-endian if needed so we always serialize clean LE TIFF
  if (entry.littleEndian) return entry.rawBytes;
  const { type, count, rawBytes } = entry;
  const out = new Uint8Array(rawBytes.length);
  const src = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const dst = new DataView(out.buffer);

  if (type === 3 || type === 8) {
    for (let i = 0; i < count; i++) {
      dst.setUint16(i * 2, src.getUint16(i * 2, false), true);
    }
  } else if (type === 4 || type === 9 || type === 11) {
    for (let i = 0; i < count; i++) {
      dst.setUint32(i * 4, src.getUint32(i * 4, false), true);
    }
  } else if (type === 5 || type === 10) {
    for (let i = 0; i < count * 2; i++) {
      dst.setUint32(i * 4, src.getUint32(i * 4, false), true);
    }
  } else if (type === 12) {
    for (let i = 0; i < count; i++) {
      dst.setFloat64(i * 8, src.getFloat64(i * 8, false), true);
    }
  } else {
    out.set(rawBytes);
  }
  return out;
}

function parseTiff(tiffBytes) {
  if (tiffBytes.length < 8) return null;
  let littleEndian;
  if (tiffBytes[0] === 0x49 && tiffBytes[1] === 0x49) {
    littleEndian = true;
  } else if (tiffBytes[0] === 0x4d && tiffBytes[1] === 0x4d) {
    littleEndian = false;
  } else {
    return null;
  }

  const view = new DataView(tiffBytes.buffer, tiffBytes.byteOffset, tiffBytes.byteLength);
  if (view.getUint16(2, littleEndian) !== 42) return null;

  const ifd0Offset = view.getUint32(4, littleEndian);
  const ifd0 = parseIfdEntries(view, tiffBytes, ifd0Offset, littleEndian);

  let exifIfd = [];
  let gpsIfd = [];

  for (const entry of ifd0) {
    if (entry.tag === 0x8769) {
      const ptr = decodeEntryValue(entry);
      if (typeof ptr === 'number') {
        exifIfd = parseIfdEntries(view, tiffBytes, ptr, littleEndian);
      }
    } else if (entry.tag === 0x8825) {
      const ptr = decodeEntryValue(entry);
      if (typeof ptr === 'number') {
        gpsIfd = parseIfdEntries(view, tiffBytes, ptr, littleEndian);
      }
    }
  }

  return { ifd0, exifIfd, gpsIfd };
}

function serializeIfd(entries, startOffset) {
  // Sort entries by tag ascending per TIFF 6.0 spec
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const dirSize = 2 + sorted.length * 12 + 4;
  let dataCursor = startOffset + dirSize;
  const extraChunks = [];

  const dirBuf = new Uint8Array(dirSize);
  const dirView = new DataView(dirBuf.buffer);
  dirView.setUint16(0, sorted.length, true);

  let pos = 2;
  for (const entry of sorted) {
    const raw = convertEntryEndianness(entry);
    dirView.setUint16(pos, entry.tag, true);
    dirView.setUint16(pos + 2, entry.type, true);
    dirView.setUint32(pos + 4, entry.count, true);

    if (raw.length <= 4) {
      dirBuf.set(raw, pos + 8);
    } else {
      dirView.setUint32(pos + 8, dataCursor, true);
      extraChunks.push(raw);
      dataCursor += raw.length;
      if (raw.length % 2 === 1) {
        extraChunks.push(new Uint8Array([0]));
        dataCursor += 1;
      }
    }
    pos += 12;
  }

  // Next IFD offset = 0 (omit IFD1 thumbnail cleanly)
  dirView.setUint32(pos, 0, true);

  return {
    bytes: concatUint8Arrays([dirBuf, ...extraChunks]),
    nextOffset: dataCursor
  };
}

function makeLongEntry(tag, value) {
  const rawBytes = new Uint8Array(4);
  new DataView(rawBytes.buffer).setUint32(0, value, true);
  return { tag, type: 4, count: 1, rawBytes, littleEndian: true };
}

function cleanTiffBuffer(tiffBytes, options = {}) {
  const { keepGps = false, stripComments = true } = options;
  const parsed = parseTiff(tiffBytes);
  if (!parsed) return null;

  // Filter ExifIFD first
  const cleanExif = parsed.exifIfd.filter((entry) => {
    if (SMART_STRIP_EXIF_TAGS.has(entry.tag)) return false;
    if (entry.tag === 0x9286) {
      // UserComment
      if (stripComments) return false;
      const val = decodeEntryValue(entry);
      if (containsAiKeyword(val)) return false;
    }
    // Strip InteropIFD pointer (0xA005) since we don't rewrite sub-sub-IFDs
    if (entry.tag === 0xa005) return false;
    return true;
  });

  // Filter GPSIFD
  const cleanGps = keepGps ? parsed.gpsIfd : [];

  // Filter IFD0 (exclude sub-IFD pointers temporarily; we'll re-add with exact offsets)
  const cleanIfd0Base = parsed.ifd0.filter((entry) => {
    if (entry.tag === 0x8769 || entry.tag === 0x8825) return false;
    if (SMART_STRIP_IFD0_TAGS.has(entry.tag)) return false;
    if (entry.tag === 0x010e) {
      // ImageDescription
      if (stripComments) return false;
      const val = decodeEntryValue(entry);
      if (containsAiKeyword(val)) return false;
    }
    return true;
  });

  if (cleanIfd0Base.length === 0 && cleanExif.length === 0 && cleanGps.length === 0) {
    return null;
  }

  // Two-pass layout to compute exact offsets for ExifIFD and GPSIFD pointers
  const ifd0WithPlaceholders = [...cleanIfd0Base];
  if (cleanExif.length > 0) ifd0WithPlaceholders.push(makeLongEntry(0x8769, 0));
  if (cleanGps.length > 0) ifd0WithPlaceholders.push(makeLongEntry(0x8825, 0));

  const header = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  const pass1Ifd0 = serializeIfd(ifd0WithPlaceholders, 8);

  let cursor = pass1Ifd0.nextOffset;
  let exifOffset = 0;
  let gpsOffset = 0;
  const subIfdBuffers = [];

  if (cleanExif.length > 0) {
    exifOffset = cursor;
    const exifSerialized = serializeIfd(cleanExif, exifOffset);
    subIfdBuffers.push(exifSerialized.bytes);
    cursor = exifSerialized.nextOffset;
  }

  if (cleanGps.length > 0) {
    gpsOffset = cursor;
    const gpsSerialized = serializeIfd(cleanGps, gpsOffset);
    subIfdBuffers.push(gpsSerialized.bytes);
    cursor = gpsSerialized.nextOffset;
  }

  // Final IFD0 with exact offsets
  const finalIfd0Entries = [...cleanIfd0Base];
  if (cleanExif.length > 0) finalIfd0Entries.push(makeLongEntry(0x8769, exifOffset));
  if (cleanGps.length > 0) finalIfd0Entries.push(makeLongEntry(0x8825, gpsOffset));

  const finalIfd0 = serializeIfd(finalIfd0Entries, 8);
  return concatUint8Arrays([header, finalIfd0.bytes, ...subIfdBuffers]);
}

function inspectTiff(tiffBytes, report) {
  const parsed = parseTiff(tiffBytes);
  if (!parsed) return;

  for (const entry of parsed.ifd0) {
    const val = decodeEntryValue(entry);
    if (entry.tag === 0x0131 || entry.tag === 0x000b || entry.tag === 0x013c) {
      if (val) {
        report.aiRisks.push({
          source: `EXIF ${IFD0_TAG_NAMES[entry.tag]}`,
          detail: String(val),
          severity: containsAiKeyword(val) ? 'high' : 'medium'
        });
      }
    } else if (entry.tag === 0x02bc) {
      report.aiRisks.push({
        source: 'EXIF Embedded XMP',
        detail: 'Embedded XMP packet inside EXIF',
        severity: 'high'
      });
    } else if (entry.tag === 0x83bb || entry.tag === 0x8649) {
      report.aiRisks.push({
        source: 'EXIF Embedded IPTC/Photoshop',
        detail: 'Embedded Adobe/IPTC block inside EXIF',
        severity: 'high'
      });
    } else if (entry.tag === 0x010e && val) {
      report.aiRisks.push({
        source: 'EXIF ImageDescription',
        detail: String(val).slice(0, 120),
        severity: containsAiKeyword(val) ? 'high' : 'low'
      });
    } else if (IFD0_TAG_NAMES[entry.tag] && val !== null && val !== '') {
      report.cameraInfo.push({
        label: IFD0_TAG_NAMES[entry.tag],
        value: formatCameraValue(entry.tag, val)
      });
    }
  }

  for (const entry of parsed.exifIfd) {
    const val = decodeEntryValue(entry);
    if (entry.tag === 0x9286 && val) {
      report.aiRisks.push({
        source: 'EXIF UserComment',
        detail: String(val).slice(0, 120),
        severity: containsAiKeyword(val) ? 'high' : 'low'
      });
    } else if (entry.tag === 0x927c) {
      report.aiRisks.push({
        source: 'EXIF MakerNote',
        detail: `Vendor-specific block (${entry.rawBytes.length} bytes)`,
        severity: 'low'
      });
    } else if (EXIF_TAG_NAMES[entry.tag] && val !== null && val !== '') {
      report.cameraInfo.push({
        label: EXIF_TAG_NAMES[entry.tag],
        value: formatCameraValue(entry.tag, val)
      });
    }
  }

  if (parsed.gpsIfd.length > 0) {
    report.hasGps = true;
  }
}

/* ==========================================================================
   JPEG INSPECTOR & CLEANER
   ========================================================================== */

function findJpegEoi(bytes, sosStart) {
  // Walk entropy-coded scan data from SOS marker to find true EOI (0xFF 0xD9)
  if (sosStart + 4 > bytes.length) return bytes.length;
  const sosHeaderLen = (bytes[sosStart + 2] << 8) | bytes[sosStart + 3];
  let i = sosStart + 2 + sosHeaderLen;

  while (i < bytes.length - 1) {
    if (bytes[i] === 0xff) {
      let next = bytes[i + 1];
      // Skip fill 0xFF bytes
      while (next === 0xff && i + 2 < bytes.length) {
        i++;
        next = bytes[i + 1];
      }
      if (next === 0x00) {
        // Byte-stuffed 0xFF inside scan data
        i += 2;
        continue;
      }
      if (next >= 0xd0 && next <= 0xd7) {
        // Restart marker inside scan data
        i += 2;
        continue;
      }
      if (next === 0xd9) {
        // True EOI!
        return i + 2;
      }
      if (next === 0xda) {
        // Another progressive scan (SOS)
        if (i + 4 > bytes.length) return bytes.length;
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        i += 2 + len;
        continue;
      }
      // Other marker between progressive scans (e.g. DHT 0xC4, DRI 0xDD)
      if (i + 4 <= bytes.length) {
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        i += 2 + len;
        continue;
      }
    }
    i++;
  }
  return bytes.length;
}

function processJpeg(bytes, mode, options) {
  const report = {
    format: 'JPEG',
    aiRisks: [],
    cameraInfo: [],
    hasGps: false,
    hasIccProfile: false,
    removedSegments: [],
    originalBytes: bytes.length
  };

  const outChunks = [new Uint8Array([0xff, 0xd8])];
  let offset = 2;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    offset++;

    // Start of Scan: copy verbatim up to true EOI (strips any trailing MPF/C2PA/Pixel data after EOI)
    if (marker === 0xda) {
      const sosStart = offset - 2;
      const eoiEnd = findJpegEoi(bytes, sosStart);
      if (eoiEnd < bytes.length) {
        const trailingLen = bytes.length - eoiEnd;
        report.aiRisks.push({
          source: 'JPEG Trailing Data',
          detail: `${trailingLen} bytes appended after EOI (often AI edit / Motion Photo / C2PA trailer)`,
          severity: 'medium'
        });
        report.removedSegments.push('Trailing Data');
      }
      outChunks.push(bytes.subarray(sosStart, eoiEnd));
      break;
    }

    if (marker === 0xd9) {
      outChunks.push(new Uint8Array([0xff, 0xd9]));
      break;
    }

    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      outChunks.push(new Uint8Array([0xff, marker]));
      continue;
    }

    if (offset + 2 > bytes.length) break;
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    const segStart = offset - 2;
    const payloadStart = offset + 2;
    const payloadEnd = offset + segLen;
    if (payloadEnd > bytes.length) break;

    const payload = bytes.subarray(payloadStart, payloadEnd);
    const fullSegment = bytes.subarray(segStart, payloadEnd);

    if (marker === 0xe1) {
      // APP1: EXIF or XMP
      if (matchAscii(payload, 0, 'Exif\0\0')) {
        const tiffBytes = payload.subarray(6);
        inspectTiff(tiffBytes, report);

        if (mode === 'smart') {
          const cleanedTiff = cleanTiffBuffer(tiffBytes, options);
          if (cleanedTiff) {
            const newPayloadLen = 2 + 6 + cleanedTiff.length;
            const header = new Uint8Array([
              0xff, 0xe1,
              (newPayloadLen >> 8) & 0xff, newPayloadLen & 0xff,
              0x45, 0x78, 0x69, 0x66, 0x00, 0x00
            ]);
            outChunks.push(header, cleanedTiff);
          } else {
            report.removedSegments.push('EXIF');
          }
        } else {
          report.removedSegments.push('EXIF');
        }
      } else if (
        matchAscii(payload, 0, 'http://ns.adobe.com/xap/1.0/') ||
        matchAscii(payload, 0, 'http://ns.adobe.com/xmp/extension/')
      ) {
        const xmpText = TEXT_DECODER.decode(payload);
        const hits = extractMatchingKeywords(xmpText);
        report.aiRisks.push({
          source: 'XMP Metadata (APP1)',
          detail: hits.length > 0
            ? `Detected AI/editor markers: ${hits.slice(0, 5).join(', ')}`
            : `Adobe/IPTC XMP block (${payload.length} bytes)`,
          severity: 'high'
        });
        report.removedSegments.push('XMP');
      } else {
        // Unknown APP1 — strip
        report.removedSegments.push('APP1');
      }
    } else if (marker === 0xeb) {
      // APP11: C2PA / JUMBF Content Credentials!
      report.aiRisks.push({
        source: 'C2PA / Content Credentials (APP11)',
        detail: `JUMBF cryptographic provenance block (${payload.length} bytes) — primary Meta/IG AI trigger`,
        severity: 'high'
      });
      report.removedSegments.push('C2PA (APP11)');
    } else if (marker === 0xed) {
      // APP13: Photoshop IRB / IPTC IIM
      report.aiRisks.push({
        source: 'IPTC / Photoshop IRB (APP13)',
        detail: `Photoshop/IPTC edit metadata (${payload.length} bytes)`,
        severity: 'high'
      });
      report.removedSegments.push('IPTC/Photoshop (APP13)');
    } else if (marker === 0xfe) {
      // COM: JPEG Comment
      const comment = TEXT_DECODER.decode(payload).trim();
      report.aiRisks.push({
        source: 'JPEG Comment (COM)',
        detail: comment ? comment.slice(0, 100) : `${payload.length} bytes`,
        severity: containsAiKeyword(comment) ? 'high' : 'low'
      });
      report.removedSegments.push('Comment');
    } else if (marker === 0xe2) {
      // APP2: Preserve ICC_PROFILE for accurate colors, strip MPF/other APP2
      if (matchAscii(payload, 0, 'ICC_PROFILE\0')) {
        report.hasIccProfile = true;
        outChunks.push(fullSegment);
      } else {
        report.removedSegments.push('APP2');
      }
    } else if (marker === 0xe0) {
      // APP0: JFIF — always keep
      outChunks.push(fullSegment);
    } else if (marker >= 0xe3 && marker <= 0xef) {
      // Other APP3..APP15 (e.g., APP12 Ducky, APP14 Adobe transform)
      if (marker === 0xee && matchAscii(payload, 0, 'Adobe')) {
        // APP14 Adobe color transform flag is needed for CMYK/YCCK decoding — keep!
        outChunks.push(fullSegment);
      } else {
        report.removedSegments.push(`APP${marker - 0xe0}`);
      }
    } else {
      // Essential JPEG structural markers (DQT, DHT, SOF0..SOF15, DRI, etc.)
      outChunks.push(fullSegment);
    }

    offset = payloadEnd;
  }

  const cleanedBytes = concatUint8Arrays(outChunks);
  report.cleanedBytes = cleanedBytes.length;
  return { bytes: cleanedBytes, report, mimeType: 'image/jpeg' };
}

/* ==========================================================================
   PNG INSPECTOR & CLEANER
   ========================================================================== */

function buildPngChunk(typeStr, dataBytes) {
  const chunk = new Uint8Array(12 + dataBytes.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataBytes.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = typeStr.charCodeAt(i);
  chunk.set(dataBytes, 8);
  const crc = crc32(chunk.subarray(4, 8 + dataBytes.length));
  view.setUint32(8 + dataBytes.length, crc, false);
  return chunk;
}

function processPng(bytes, mode, options) {
  const report = {
    format: 'PNG',
    aiRisks: [],
    cameraInfo: [],
    hasGps: false,
    hasIccProfile: false,
    removedSegments: [],
    originalBytes: bytes.length
  };

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const outChunks = [bytes.subarray(0, 8)]; // PNG signature
  let offset = 8;

  const KEEP_CHUNKS = new Set([
    'IHDR', 'PLTE', 'tRNS', 'cHRM', 'gAMA', 'iCCP',
    'sBIT', 'sRGB', 'cICP', 'pHYs', 'IDAT', 'IEND', 'acTL', 'fcTL', 'fdAT'
  ]);

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = LATIN1_DECODER.decode(bytes.subarray(offset + 4, offset + 8));
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > bytes.length) break;

    const payload = bytes.subarray(offset + 8, offset + 8 + length);
    const fullChunk = bytes.subarray(offset, chunkEnd);

    if (type === 'caBX') {
      report.aiRisks.push({
        source: 'PNG C2PA Content Credentials (caBX)',
        detail: `C2PA provenance chunk (${length} bytes) — primary Meta/IG AI trigger`,
        severity: 'high'
      });
      report.removedSegments.push('C2PA (caBX)');
    } else if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      const text = TEXT_DECODER.decode(payload);
      const keyEnd = payload.indexOf(0);
      const key = keyEnd > 0 ? LATIN1_DECODER.decode(payload.subarray(0, keyEnd)) : type;
      const hits = extractMatchingKeywords(text);
      report.aiRisks.push({
        source: `PNG ${type} (${key})`,
        detail: hits.length > 0
          ? `Detected AI/editor markers: ${hits.slice(0, 5).join(', ')}`
          : `Text metadata chunk (${length} bytes)`,
        severity: hits.length > 0 || key.toLowerCase().includes('xmp') || key === 'parameters' || key === 'prompt' ? 'high' : 'medium'
      });
      report.removedSegments.push(`${type}:${key}`);
    } else if (type === 'eXIf') {
      inspectTiff(payload, report);
      if (mode === 'smart') {
        const cleanedTiff = cleanTiffBuffer(payload, options);
        if (cleanedTiff) {
          outChunks.push(buildPngChunk('eXIf', cleanedTiff));
        } else {
          report.removedSegments.push('eXIf');
        }
      } else {
        report.removedSegments.push('eXIf');
      }
    } else if (KEEP_CHUNKS.has(type)) {
      if (type === 'iCCP' || type === 'sRGB') report.hasIccProfile = true;
      outChunks.push(fullChunk);
    } else {
      // Strip ancillary unknown/time chunks (tIME, etc.)
      report.removedSegments.push(type);
    }

    offset = chunkEnd;
    if (type === 'IEND') break;
  }

  const cleanedBytes = concatUint8Arrays(outChunks);
  report.cleanedBytes = cleanedBytes.length;
  return { bytes: cleanedBytes, report, mimeType: 'image/png' };
}

/* ==========================================================================
   WEBP INSPECTOR & CLEANER
   ========================================================================== */

function buildRiffChunk(fourCC, dataBytes) {
  const pad = dataBytes.length % 2 === 1 ? 1 : 0;
  const chunk = new Uint8Array(8 + dataBytes.length + pad);
  const view = new DataView(chunk.buffer);
  for (let i = 0; i < 4; i++) chunk[i] = fourCC.charCodeAt(i);
  view.setUint32(4, dataBytes.length, true);
  chunk.set(dataBytes, 8);
  return chunk;
}

function processWebp(bytes, mode, options) {
  const report = {
    format: 'WebP',
    aiRisks: [],
    cameraInfo: [],
    hasGps: false,
    hasIccProfile: false,
    removedSegments: [],
    originalBytes: bytes.length
  };

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  const keptChunks = [];
  let vp8xChunkIndex = -1;
  let keptExif = false;

  while (offset + 8 <= bytes.length) {
    const fourCC = LATIN1_DECODER.decode(bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const paddedSize = size + (size % 2);
    const payloadStart = offset + 8;
    const payloadEnd = Math.min(bytes.length, payloadStart + size);
    const payload = bytes.subarray(payloadStart, payloadEnd);

    if (fourCC === 'XMP ') {
      const xmpText = TEXT_DECODER.decode(payload);
      const hits = extractMatchingKeywords(xmpText);
      report.aiRisks.push({
        source: 'WebP XMP Chunk',
        detail: hits.length > 0
          ? `Detected AI/editor markers: ${hits.slice(0, 5).join(', ')}`
          : `XMP metadata (${size} bytes)`,
        severity: 'high'
      });
      report.removedSegments.push('XMP');
    } else if (fourCC === 'C2PA' || fourCC === 'JUMB') {
      report.aiRisks.push({
        source: `WebP ${fourCC} (Content Credentials)`,
        detail: `C2PA provenance block (${size} bytes) — primary Meta/IG AI trigger`,
        severity: 'high'
      });
      report.removedSegments.push(fourCC);
    } else if (fourCC === 'EXIF') {
      const hasExifPrefix = matchAscii(payload, 0, 'Exif\0\0');
      const tiffSlice = hasExifPrefix ? payload.subarray(6) : payload;
      inspectTiff(tiffSlice, report);

      if (mode === 'smart') {
        const cleanedTiff = cleanTiffBuffer(tiffSlice, options);
        if (cleanedTiff) {
          keptChunks.push(buildRiffChunk('EXIF', cleanedTiff));
          keptExif = true;
        } else {
          report.removedSegments.push('EXIF');
        }
      } else {
        report.removedSegments.push('EXIF');
      }
    } else if (fourCC === 'VP8X') {
      const copy = new Uint8Array(payload);
      vp8xChunkIndex = keptChunks.length;
      keptChunks.push({ isVp8x: true, payload: copy });
    } else if (
      fourCC === 'VP8 ' ||
      fourCC === 'VP8L' ||
      fourCC === 'ALPH' ||
      fourCC === 'ANIM' ||
      fourCC === 'ANMF' ||
      fourCC === 'ICCP'
    ) {
      if (fourCC === 'ICCP') report.hasIccProfile = true;
      keptChunks.push(buildRiffChunk(fourCC, payload));
    } else {
      report.removedSegments.push(fourCC.trim() || 'Unknown');
    }

    offset = payloadStart + paddedSize;
  }

  // Finalize VP8X flags: clear XMP bit (0x04) and update EXIF bit (0x08)
  const finalSubChunks = keptChunks.map((item, idx) => {
    if (idx === vp8xChunkIndex && item.isVp8x) {
      const flags = item.payload[0];
      let nextFlags = flags & ~0x04; // Clear XMP bit
      if (!keptExif) nextFlags &= ~0x08; // Clear EXIF bit if EXIF removed
      else nextFlags |= 0x08;
      item.payload[0] = nextFlags;
      return buildRiffChunk('VP8X', item.payload);
    }
    return item;
  });

  const body = concatUint8Arrays(finalSubChunks);
  const header = new Uint8Array(12);
  header.set(TEXT_ENCODER.encode('RIFF'), 0);
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  header.set(TEXT_ENCODER.encode('WEBP'), 8);

  const cleanedBytes = concatUint8Arrays([header, body]);
  report.cleanedBytes = cleanedBytes.length;
  return { bytes: cleanedBytes, report, mimeType: 'image/webp' };
}

/* ==========================================================================
   PUBLIC API
   ========================================================================== */

export function cleanImageBytes(uint8Array, options = {}) {
  const mode = options.mode || 'smart'; // 'smart' | 'full'
  const format = detectFormat(uint8Array);

  if (format === 'jpeg') {
    return processJpeg(uint8Array, mode, options);
  }
  if (format === 'png') {
    return processPng(uint8Array, mode, options);
  }
  if (format === 'webp') {
    return processWebp(uint8Array, mode, options);
  }

  throw new Error('Unsupported image format. Please upload a JPEG, PNG, or WebP file.');
}

export function inspectImageBytes(uint8Array) {
  const { report } = cleanImageBytes(uint8Array, { mode: 'smart', keepGps: true });
  return report;
}
