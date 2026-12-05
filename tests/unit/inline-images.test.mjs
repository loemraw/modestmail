import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bodyImageParts,
  cidFromSrc,
  imageDataUrl,
  isInlineImage,
  listedParts,
  MAX_INLINE_IMAGE_BYTES,
  placeImages,
} from "../../web/core/inline-images.js";

const part = (partId, type, extra = {}) => ({ partId, blobId: `b${partId}`, type, size: 100, name: null, cid: null, ...extra });

test("MAX_INLINE_IMAGE_BYTES is ten million bytes", () => {
  assert.equal(MAX_INLINE_IMAGE_BYTES, 10_000_000);
});

test("isInlineImage takes image types in any case, SVG included", () => {
  const types = ["image/png", "image/jpeg", "image/jpg", "IMAGE/PNG", "Image/Gif", "image/svg+xml", "image/vnd.microsoft.icon", "image/x-icon"];
  for (const type of types) {
    assert.equal(isInlineImage(part("1", type)), true, type);
  }
});

test("isInlineImage refuses a type that isn't an image's, or isn't one well formed", () => {
  const types = [
    "text/plain",
    "text/html",
    "application/pdf",
    "video/mp4",
    "image/",
    "image",
    "image/-png",
    "image/png; charset=x",
    " image/png",
    "image/png ",
    "image/p g",
    null,
    undefined,
    "",
  ];
  for (const type of types) {
    assert.equal(isInlineImage(part("1", type)), false, String(type));
  }
});

test("isInlineImage takes an image of exactly the cap and refuses one a byte larger", () => {
  assert.equal(isInlineImage(part("1", "image/png", { size: MAX_INLINE_IMAGE_BYTES })), true);
  assert.equal(isInlineImage(part("1", "image/png", { size: MAX_INLINE_IMAGE_BYTES + 1 })), false);
});

test("isInlineImage refuses an image without a size", () => {
  for (const size of [undefined, null, "100", Number.NaN]) {
    assert.equal(isInlineImage(part("1", "image/png", { size })), false, String(size));
  }
});

test("cidFromSrc returns what follows cid:, whatever the case of cid:", () => {
  for (const value of ["cid:logo@example.test", "CID:logo@example.test", "Cid:logo@example.test"]) {
    assert.equal(cidFromSrc(value), "logo@example.test", value);
  }
});

test("cidFromSrc trims whitespace before cid: and around the content id", () => {
  assert.equal(cidFromSrc("  cid:  logo@example.test \n"), "logo@example.test");
  assert.equal(cidFromSrc("\tcid:logo@example.test"), "logo@example.test");
});

test("cidFromSrc keeps the content id's own case", () => {
  assert.equal(cidFromSrc("cid:Logo@Example.test"), "Logo@Example.test");
});

test("cidFromSrc percent-decodes the content id after trimming it", () => {
  assert.equal(cidFromSrc("cid:part%201%40example.test"), "part 1@example.test");
  assert.equal(cidFromSrc("cid: %20logo@example.test"), " logo@example.test");
});

test("cidFromSrc returns the trimmed content id undecoded when its percent-encoding isn't valid", () => {
  assert.equal(cidFromSrc("cid: 100%@example.test "), "100%@example.test");
  assert.equal(cidFromSrc("cid:%E0%A4%A@example.test"), "%E0%A4%A@example.test");
});

test("cidFromSrc returns null for a value that isn't a cid: URL", () => {
  const values = ["https://example.com/logo.png", "data:image/png;base64,AAAA", "logo.png", "mid:x@example.test", "xcid:logo", "", null, undefined];
  for (const value of values) {
    assert.equal(cidFromSrc(value), null, String(value));
  }
});

test("bodyImageParts returns htmlBody's images in body order, leaving out text, other types and images over the cap", () => {
  const first = part("2", "image/png");
  const second = part("5", "IMAGE/JPEG");
  const email = {
    htmlBody: [
      part("1", "text/plain"),
      first,
      part("3", "audio/mpeg"),
      part("4", "image/png", { size: MAX_INLINE_IMAGE_BYTES + 1 }),
      second,
      part("6", "text/html"),
    ],
  };
  assert.deepEqual(bodyImageParts(email, { canDownload: true }), [first, second]);
});

test("bodyImageParts returns nothing when parts can't be downloaded", () => {
  const email = { htmlBody: [part("1", "image/png")] };
  assert.deepEqual(bodyImageParts(email, { canDownload: false }), []);
});

test("bodyImageParts returns nothing for an email without htmlBody", () => {
  assert.deepEqual(bodyImageParts({}, { canDownload: true }), []);
});

test("placeImages maps each content id to the attachment with exactly that cid", () => {
  const logo = part("3", "image/png", { cid: "logo@example.test" });
  const chart = part("4", "image/gif", { cid: "chart@example.test" });
  const { cidImages } = placeImages({ attachments: [logo, chart] }, ["chart@example.test", "logo@example.test"], {
    canDownload: true,
  });
  assert.deepEqual([...cidImages], [
    ["chart@example.test", chart],
    ["logo@example.test", logo],
  ]);
});

test("placeImages prefers an exact match to one that differs only in case", () => {
  const upper = part("3", "image/png", { cid: "LOGO@example.test" });
  const exact = part("4", "image/png", { cid: "logo@example.test" });
  const { cidImages } = placeImages({ attachments: [upper, exact] }, ["logo@example.test"], { canDownload: true });
  assert.equal(cidImages.get("logo@example.test"), exact);
});

test("placeImages falls back to a cid that differs only in case", () => {
  const logo = part("3", "image/png", { cid: "LOGO@Example.TEST" });
  const { cidImages } = placeImages({ attachments: [logo] }, ["logo@example.test"], { canDownload: true });
  assert.equal(cidImages.get("logo@example.test"), logo);
});

test("placeImages maps two content ids to the one part both name", () => {
  const logo = part("3", "image/png", { cid: "logo@example.test" });
  const { cidImages } = placeImages({ attachments: [logo] }, ["logo@example.test", "Logo@example.test"], {
    canDownload: true,
  });
  assert.deepEqual([...cidImages], [
    ["logo@example.test", logo],
    ["Logo@example.test", logo],
  ]);
});

test("placeImages counts only images: a part of another type with the cid doesn't match", () => {
  const notes = part("3", "text/plain", { cid: "notes@example.test" });
  const { cidImages } = placeImages({ attachments: [notes] }, ["notes@example.test"], { canDownload: true });
  assert.equal(cidImages.size, 0);
});

test("placeImages skips a non-image with the exact cid for an image whose cid differs only in case", () => {
  const notes = part("3", "text/plain", { cid: "logo@example.test" });
  const logo = part("4", "image/png", { cid: "Logo@example.test" });
  const { cidImages } = placeImages({ attachments: [notes, logo] }, ["logo@example.test"], { canDownload: true });
  assert.equal(cidImages.get("logo@example.test"), logo);
});

test("placeImages leaves out an image over the cap", () => {
  const big = part("3", "image/png", { cid: "big@example.test", size: MAX_INLINE_IMAGE_BYTES + 1 });
  const { cidImages } = placeImages({ attachments: [big] }, ["big@example.test"], { canDownload: true });
  assert.equal(cidImages.size, 0);
});

test("placeImages leaves out a content id no part has", () => {
  const logo = part("3", "image/png", { cid: "logo@example.test" });
  const { cidImages } = placeImages(
    { attachments: [logo, part("4", "image/png")] },
    ["missing@example.test", "logo@example.test"],
    { canDownload: true },
  );
  assert.deepEqual([...cidImages.keys()], ["logo@example.test"]);
});

test("placeImages shows an htmlBody image the HTML names by cid as a cid image and not as a body image", () => {
  const photo = part("4", "image/png", { cid: "photo@example.test" });
  const email = { htmlBody: [part("2", "text/html"), photo], attachments: [] };
  const { bodyImages, cidImages } = placeImages(email, ["photo@example.test"], { canDownload: true });
  assert.equal(cidImages.get("photo@example.test"), photo);
  assert.deepEqual(bodyImages, []);
});

test("placeImages counts a part in both htmlBody and attachments once, as it appears in htmlBody", () => {
  const photo = part("4", "image/png", { cid: "photo@example.test" });
  const email = {
    htmlBody: [part("3", "text/html"), photo, part("5", "text/html")],
    attachments: [{ ...photo }],
  };
  const { bodyImages, cidImages } = placeImages(email, ["photo@example.test"], { canDownload: true });
  assert.deepEqual([...cidImages], [["photo@example.test", photo]]);
  assert.equal(cidImages.get("photo@example.test"), photo);
  assert.deepEqual(bodyImages, []);
});

test("placeImages prefers an exact match in attachments to one in htmlBody that differs only in case", () => {
  const upper = part("2", "image/png", { cid: "LOGO@example.test" });
  const exact = part("3", "image/png", { cid: "logo@example.test" });
  const email = { htmlBody: [part("1", "text/html"), upper], attachments: [exact] };
  const { bodyImages, cidImages } = placeImages(email, ["logo@example.test"], { canDownload: true });
  assert.equal(cidImages.get("logo@example.test"), exact);
  assert.deepEqual(bodyImages, [upper]);
});

test("placeImages keeps an htmlBody image no cid names as a body image, in body order", () => {
  const first = part("2", "image/png");
  const named = part("3", "image/png", { cid: "logo@example.test" });
  const unnamed = part("4", "image/jpeg", { cid: "unnamed@example.test" });
  const email = { htmlBody: [part("1", "text/html"), first, named, unnamed], attachments: [] };
  const { bodyImages, cidImages } = placeImages(email, ["logo@example.test"], { canDownload: true });
  assert.deepEqual(bodyImages, [first, unnamed]);
  assert.deepEqual([...cidImages], [["logo@example.test", named]]);
});

test("placeImages places nothing when parts can't be downloaded", () => {
  const photo = part("2", "image/png");
  const logo = part("3", "image/png", { cid: "logo@example.test" });
  const email = { htmlBody: [part("1", "text/html"), photo], attachments: [logo] };
  const { bodyImages, cidImages } = placeImages(email, ["logo@example.test"], { canDownload: false });
  assert.deepEqual(bodyImages, []);
  assert.ok(cidImages instanceof Map);
  assert.equal(cidImages.size, 0);
});

test("placeImages places nothing for an email without htmlBody or attachments", () => {
  const { bodyImages, cidImages } = placeImages({}, ["logo@example.test"], { canDownload: true });
  assert.deepEqual(bodyImages, []);
  assert.equal(cidImages.size, 0);
});

test("listedParts lists the body's unshown parts in body order, then the unshown attachments, in the server's order", () => {
  const audio = part("2", "audio/mpeg");
  const shownImage = part("3", "image/png");
  const bigImage = part("4", "image/png", { size: MAX_INLINE_IMAGE_BYTES + 1 });
  const video = part("6", "video/mp4");
  const photo = part("7", "image/png", { cid: "photo@example.test" });
  const logo = part("8", "image/png", { cid: "logo@example.test" });
  const report = part("9", "application/pdf", { name: "report.pdf" });
  const unreferenced = part("10", "image/png", { cid: "other@example.test" });
  const email = {
    htmlBody: [part("1", "text/plain"), audio, shownImage, bigImage, part("5", "TEXT/HTML"), video, photo],
    attachments: [report, logo, unreferenced],
  };
  const listed = listedParts(email, {
    bodyImages: [shownImage],
    cidImages: new Map([
      ["logo@example.test", logo],
      ["photo@example.test", photo],
    ]),
  });
  assert.deepEqual(listed, [audio, bigImage, video, report, unreferenced]);
});

test("listedParts compares parts by partId", () => {
  const email = {
    htmlBody: [part("1", "text/plain"), part("2", "image/png"), part("4", "image/png", { cid: "photo@example.test" })],
    attachments: [part("3", "image/png", { cid: "logo@example.test" })],
  };
  const listed = listedParts(email, {
    bodyImages: [{ partId: "2" }],
    cidImages: new Map([
      ["logo@example.test", { partId: "3" }],
      ["photo@example.test", { partId: "4" }],
    ]),
  });
  assert.deepEqual(listed, []);
});

// As the server lists multipart/mixed [multipart/alternative [text/plain, text/html], image/png]
// with the image inline and named by the HTML's cid: URL: the image is in htmlBody only.
test("listedParts leaves out an htmlBody image the HTML shows by cid", () => {
  const photo = part("4", "image/png", { name: "photo.png", cid: "photo@example.test" });
  const email = { htmlBody: [part("3", "text/html"), photo], attachments: [] };
  const images = placeImages(email, ["photo@example.test"], { canDownload: true });
  assert.deepEqual(listedParts(email, images), []);
});

test("listedParts lists every body image and attachment when nothing is shown", () => {
  const image = part("2", "image/png");
  const logo = part("3", "image/png", { cid: "logo@example.test" });
  const email = { htmlBody: [part("1", "text/plain"), image], attachments: [logo] };
  assert.deepEqual(listedParts(email, { bodyImages: [], cidImages: new Map() }), [image, logo]);
});

// As the server lists Apple Mail's HTML with an image between two HTML parts: multipart/alternative
// [text/plain, multipart/mixed [text/html, image/png, text/html]] puts the image in both lists.
function imageInBodyAndAttachments() {
  const image = part("4", "image/png", { name: "photo.png", cid: "photo@example.test" });
  const email = {
    htmlBody: [part("3", "text/html"), image, part("5", "text/html")],
    attachments: [{ ...image }],
  };
  return { email, image };
}

test("listedParts leaves out an attachment that is also in htmlBody and shown there", () => {
  const { email } = imageInBodyAndAttachments();
  const images = placeImages(email, [], { canDownload: true });
  assert.deepEqual(images.bodyImages.map((each) => each.partId), ["4"]);
  assert.deepEqual(listedParts(email, images), []);
});

test("listedParts leaves out a part that is in htmlBody and in attachments when the HTML shows it by cid", () => {
  const { email } = imageInBodyAndAttachments();
  const images = placeImages(email, ["photo@example.test"], { canDownload: true });
  assert.deepEqual(images.bodyImages, []);
  assert.deepEqual(listedParts(email, images), []);
});

test("listedParts lists a part that is in htmlBody and in attachments once, from the body, when it isn't shown", () => {
  const { email, image } = imageInBodyAndAttachments();
  const images = placeImages(email, ["photo@example.test"], { canDownload: false });
  assert.deepEqual(listedParts(email, images), [image]);
});

test("listedParts lists nothing for an email without htmlBody or attachments", () => {
  assert.deepEqual(listedParts({}, { bodyImages: [], cidImages: new Map() }), []);
});

test("imageDataUrl base64-encodes the bytes after the type", () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
  assert.equal(imageDataUrl("image/png", bytes), "data:image/png;base64,iVBORw0KGgoA/w==");
});

test("imageDataUrl encodes no bytes as an empty URL body", () => {
  assert.equal(imageDataUrl("image/gif", new Uint8Array()), "data:image/gif;base64,");
});

test("imageDataUrl encodes a megabyte of bytes in full", () => {
  const bytes = new Uint8Array(1_000_000);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = (index * 31 + 7) % 256;
  }
  const url = imageDataUrl("image/jpeg", bytes);
  const prefix = "data:image/jpeg;base64,";
  assert.ok(url.startsWith(prefix));
  assert.equal(url.slice(prefix.length), Buffer.from(bytes).toString("base64"));
});
