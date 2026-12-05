// An email's own images: which of its parts show as images in its body, which are listed under
// it instead, and the data: URL an image is shown from.

/** The largest part, in bytes, shown as an image in its email's body; a larger one is listed. */
export const MAX_INLINE_IMAGE_BYTES = 10_000_000;

const IMAGE_TYPE = /^image\/[a-z0-9][a-z0-9.+-]*$/;
const CID_URL = /^\s*cid:/i;
const TEXT_TYPES = new Set(["text/plain", "text/html"]);
const BYTES_PER_CHUNK = 0x8000;

/**
 * Whether a part can be shown as an image in its email's body: its type, lowercased, is an
 * image's, and its size is at most MAX_INLINE_IMAGE_BYTES.
 *
 * @param {{type?: string|null, size?: number}} part
 * @returns {boolean}
 */
export function isInlineImage(part) {
  return IMAGE_TYPE.test((part.type ?? "").toLowerCase()) && Number.isFinite(part.size) && part.size <= MAX_INLINE_IMAGE_BYTES;
}

/**
 * The content id a cid: URL names (RFC 2392): what follows "cid:", trimmed and percent-decoded,
 * or trimmed alone when it isn't valid percent-encoding.
 *
 * @param {string|null} value Such as an attribute's value.
 * @returns {string|null} null when value isn't a cid: URL.
 */
export function cidFromSrc(value) {
  if (typeof value !== "string" || !CID_URL.test(value)) {
    return null;
  }
  const cid = value.replace(CID_URL, "").trim();
  try {
    return decodeURIComponent(cid);
  } catch {
    return cid;
  }
}

/**
 * The parts of an email's body that can be shown as images where they stand: those of htmlBody
 * that pass isInlineImage, in body order.
 *
 * @param {Object} email With htmlBody.
 * @param {Object} options
 * @param {boolean} options.canDownload Whether the session gives parts a download URL.
 * @returns {Object[]} [] when canDownload is false.
 */
export function bodyImageParts(email, { canDownload }) {
  return canDownload ? (email.htmlBody ?? []).filter(isInlineImage) : [];
}

/**
 * Where an email's own images show. A part its HTML names by cid: URL shows only there; the other
 * parts bodyImageParts gives show where they stand in the body.
 *
 * Each content id is matched to a part of htmlBody or, after those, of attachments, that has a
 * cid and passes isInlineImage: the first whose cid is the same, or failing that the first whose
 * cid is the same ignoring case. A part in both lists counts once, as it first appears.
 *
 * @param {Object} email With htmlBody and attachments.
 * @param {string[]} cids The content ids the email's HTML names.
 * @param {Object} options
 * @param {boolean} options.canDownload Whether the session gives parts a download URL.
 * @returns {{bodyImages: Object[], cidImages: Map<string, Object>}} The parts shown in the body,
 *   in body order, and the part each matched content id shows. [] and an empty Map when
 *   canDownload is false.
 */
export function placeImages(email, cids, { canDownload }) {
  const cidImages = new Map();
  if (!canDownload) {
    return { bodyImages: [], cidImages };
  }
  const partsById = new Map();
  for (const part of [...(email.htmlBody ?? []), ...(email.attachments ?? [])]) {
    if (!partsById.has(part.partId)) {
      partsById.set(part.partId, part);
    }
  }
  const candidates = [...partsById.values()].filter((part) => typeof part.cid === "string" && isInlineImage(part));
  for (const cid of cids) {
    const part =
      candidates.find((candidate) => candidate.cid === cid) ??
      candidates.find((candidate) => candidate.cid.toLowerCase() === cid.toLowerCase());
    if (part) {
      cidImages.set(cid, part);
    }
  }
  const cidImageIds = new Set([...cidImages.values()].map((part) => part.partId));
  const bodyImages = bodyImageParts(email, { canDownload }).filter((part) => !cidImageIds.has(part.partId));
  return { bodyImages, cidImages };
}

/**
 * The parts listed under an email, each once: first the parts of htmlBody that are neither
 * text/plain nor text/html and aren't shown, in body order; then the attachments that aren't in
 * htmlBody too and aren't shown, in the server's order. Parts are compared by partId.
 *
 * @param {Object} email With htmlBody and attachments.
 * @param {Object} shown What placeImages returns.
 * @param {Object[]} shown.bodyImages
 * @param {Map<string, Object>} shown.cidImages
 * @returns {Object[]}
 */
export function listedParts(email, { bodyImages, cidImages }) {
  const bodyPartIds = new Set((email.htmlBody ?? []).map((part) => part.partId));
  const bodyImageIds = new Set(bodyImages.map((part) => part.partId));
  const cidImageIds = new Set([...cidImages.values()].map((part) => part.partId));
  const unshownBodyParts = (email.htmlBody ?? []).filter(
    (part) =>
      !TEXT_TYPES.has((part.type ?? "").toLowerCase()) && !bodyImageIds.has(part.partId) && !cidImageIds.has(part.partId),
  );
  const unshownAttachments = (email.attachments ?? []).filter(
    (part) => !bodyPartIds.has(part.partId) && !cidImageIds.has(part.partId),
  );
  return [...unshownBodyParts, ...unshownAttachments];
}

/**
 * A data: URL holding bytes, base64-encoded.
 *
 * @param {string} type The media type the URL names, such as "image/png".
 * @param {Uint8Array} bytes
 * @returns {string} `data:${type};base64,…`
 */
export function imageDataUrl(type, bytes) {
  let binary = "";
  for (let start = 0; start < bytes.length; start += BYTES_PER_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(start, start + BYTES_PER_CHUNK));
  }
  return `data:${type};base64,${btoa(binary)}`;
}
