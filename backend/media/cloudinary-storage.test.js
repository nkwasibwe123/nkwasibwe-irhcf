"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createDirectUploadSignature,
  getCloudinaryConfigStatus
} = require("./cloudinary-storage");

test("direct upload signatures expose only public credentials and fixed authenticated parameters", () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = "cloudinary://test_key:test_secret@test-cloud";
  try {
    const ticket = createDirectUploadSignature({
      publicId: "123e4567-e89b-12d3-a456-426614174000",
      folder: "nkwasibwe-irhcf/story",
      resourceType: "video",
      deliveryType: "authenticated"
    });
    assert.equal(ticket.cloudName, "test-cloud");
    assert.equal(ticket.apiKey, "test_key");
    assert.match(ticket.signature, /^[a-f0-9]{40,128}$/i);
    assert.equal(ticket.signedParams.type, "authenticated");
    assert.equal(ticket.signedParams.overwrite, false);
    assert.equal(ticket.signedParams.public_id, ticket.publicId);
    assert.equal(ticket.uploadUrl, "https://api.cloudinary.com/v1_1/test-cloud/video/upload");
    assert.equal(Object.hasOwn(ticket, "apiSecret"), false);
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});

test("direct upload signing rejects client-controlled public IDs and folders", () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = "cloudinary://test_key:test_secret@test-cloud";
  try {
    assert.throws(
      () => createDirectUploadSignature({ publicId: "../other-user/file", folder: "nkwasibwe-irhcf/story" }),
      error => error.code === "MEDIA_UPLOAD_OPTIONS_INVALID"
    );
    assert.throws(
      () => createDirectUploadSignature({ publicId: "123e4567-e89b-12d3-a456-426614174000", folder: "user-controlled" }),
      error => error.code === "MEDIA_UPLOAD_OPTIONS_INVALID"
    );
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});

test("direct upload signing rejects unsupported resource types", () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = "cloudinary://test_key:test_secret@test-cloud";
  try {
    assert.throws(
      () => createDirectUploadSignature({
        publicId: "123e4567-e89b-12d3-a456-426614174000",
        folder: "nkwasibwe-irhcf/story",
        resourceType: "auto",
        deliveryType: "authenticated"
      }),
      error => error.code === "MEDIA_UPLOAD_OPTIONS_INVALID"
    );
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});

test("Cloudinary status does not expose credentials", () => {
  const status = getCloudinaryConfigStatus({ CLOUDINARY_URL: "cloudinary://private:secret@fgk86ydf" });
  assert.deepEqual(status, { configured: true, provider: "cloudinary" });
  assert.equal(JSON.stringify(status).includes("secret"), false);
});
