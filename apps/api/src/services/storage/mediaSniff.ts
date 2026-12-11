/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Magic-byte sniffing for the attachment lane.
 *
 * THE DEFECT THIS CLOSES. The multer filter judges an upload by `file.mimetype`, which is a string the
 * CLIENT sends. Without this module nothing reads the bytes, and the consequence is mislabelled
 * attachments: a `.jpg`
 * landed and recorded as `image/png` reads as PNG forever to every consumer that trusts the column —
 * including a preview that will simply render nothing. A lane that accepts 25 MB of audio and video
 * makes that worse, not better: a 25 MB blob whose stated type is a guess is 25 MB nobody can play.
 *
 * PURE, AND FAIL-OPEN ON THE UNKNOWN — BOTH DELIBERATE. Pure (bytes in, refusal out; no fs, no
 * express) so it is unit-testable directly, the same shape as `routes/storageServeGate.ts` and
 * `main/image-cap.cjs`. Fail-open on formats it cannot identify because this is an HONESTY check on
 * the label, not an allow-list — the allow-list is the multer filter, and a sniffer that refused every
 * container it had not been taught (docx, xlsx, pdf variants, a WAV with a LIST chunk) would reject
 * real evidence to defend a metadata column. It refuses only when it can POSITIVELY identify the bytes
 * as something other than what the label claims. `.srt` is text with no magic number and is therefore
 * unsniffable by construction; that is stated here rather than faked with a heuristic.
 */

/** The byte families this module can positively identify. */
export type SniffedFamily = 'jpeg' | 'png' | 'gif' | 'webp' | 'wav' | 'mp3' | 'mp4' | 'quicktime';

/** Declared mime → the family its bytes must be. Only types we can actually sniff appear here. */
const MIME_FAMILY: Record<string, SniffedFamily> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
  'video/quicktime': 'quicktime',
};

const ascii = (b: Buffer, from: number, len: number) => b.subarray(from, from + len).toString('latin1');

/**
 * Identify the byte family, or null when these bytes are not one this module knows.
 *
 * MP4 and QuickTime share the ISO base media container and are separated by the BRAND at offset 8:
 * `qt  ` is QuickTime, everything else (isom, mp42, avc1, M4V , M4A , iso2/4/5/6) is the MP4 family.
 * That separation is honest but coarse on purpose — an `.mov` remuxed to `isom` really is readable as
 * MP4, and refusing it would be pedantry dressed as a control.
 */
export function sniffFamily(buf: Buffer): SniffedFamily | null {
  if (!buf || buf.length < 12) return null;

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf[0] === 0x89 && ascii(buf, 1, 3) === 'PNG') return 'png';
  if (ascii(buf, 0, 4) === 'GIF8') return 'gif';

  if (ascii(buf, 0, 4) === 'RIFF') {
    const form = ascii(buf, 8, 4);
    if (form === 'WAVE') return 'wav';
    if (form === 'WEBP') return 'webp';
    return null; // some other RIFF container — not ours to judge
  }

  // MP3: an ID3v2 tag, or a raw frame sync (11 set bits) with a non-reserved layer/version.
  if (ascii(buf, 0, 3) === 'ID3') return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x18) !== 0x08 && (buf[1] & 0x06) !== 0x00) return 'mp3';

  if (ascii(buf, 4, 4) === 'ftyp') {
    return ascii(buf, 8, 4) === 'qt  ' ? 'quicktime' : 'mp4';
  }

  return null;
}

export interface MimeMismatch {
  code: 'MIME_MISMATCH';
  declared: string;
  /** The family the bytes actually are, or `unrecognised` when they are not a family we know. */
  detected: SniffedFamily | 'unrecognised';
  message: string;
}

/**
 * Judge a declared mime against the leading bytes. Returns null to proceed.
 *
 * Refuses in exactly two cases, both of them a POSITIVE contradiction:
 *   · the label names a family we can sniff and the bytes are a DIFFERENT known family;
 *   · the label names a family we can sniff and the bytes are not that family at all (an unknown
 *     container claiming to be `video/mp4` is still a claim the bytes do not support).
 * A label we cannot sniff (pdf, docx, srt, csv…) is left alone — see the module header.
 */
export function checkDeclaredMime(declared: string, head: Buffer): MimeMismatch | null {
  const expected = MIME_FAMILY[(declared || '').toLowerCase()];
  if (!expected) return null; // not a sniffable claim — the allow-list already judged it

  const detected = sniffFamily(head);
  if (detected === expected) return null;

  // An unreadably short file cannot contradict anything; the storage layer will fail it honestly.
  if (!detected && (!head || head.length < 12)) return null;

  return {
    code: 'MIME_MISMATCH',
    declared,
    detected: detected ?? 'unrecognised',
    message: `The file says it is ${declared}, but its bytes are ${detected ? detected : 'not a recognisable ' + expected} — refusing to record a content type the bytes contradict.`,
  };
}

/** How many leading bytes are enough for every rule above. */
export const SNIFF_BYTES = 16;
