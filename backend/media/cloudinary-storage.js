"use strict";

const { Readable } = require("node:stream");
let cloudinaryClient = null;

function getCloudinaryClient() {
  if (!cloudinaryClient) cloudinaryClient = require("cloudinary").v2;
  return cloudinaryClient;
}

const ALLOWED_RESOURCE_TYPES = new Set(["image", "video", "raw"]);
const ALLOWED_DELIVERY_TYPES = new Set(["upload", "authenticated", "private"]);

function getCloudinaryConfigStatus(env = process.env) {
  const configured = Boolean(String(env.CLOUDINARY_URL || "").trim());
  return { configured, provider: "cloudinary" };
}

function configureCloudinary(env = process.env) {
  const url = String(env.CLOUDINARY_URL || "").trim();
  if (!url) {
    const error = new Error("Cloudinary storage is not configured. Set CLOUDINARY_URL.");
    error.code = "CLOUDINARY_NOT_CONFIGURED";
    throw error;
  }
  if (!/^cloudinary:\/\/[A-Za-z0-9_-]+:[^@]+@[A-Za-z0-9_-]+$/.test(url)) {
    const error = new Error("CLOUDINARY_URL has an invalid format.");
    error.code = "CLOUDINARY_CONFIG_INVALID";
    throw error;
  }
  const cloudinary = getCloudinaryClient();
  cloudinary.config({ url, secure: true });
  return cloudinary;
}

function createDirectUploadSignature(options = {}) {
  const client = configureCloudinary();
  const publicId = String(options.publicId || "");
  const folder = String(options.folder || "");
  const deliveryType = String(options.deliveryType || "authenticated");
  const resourceType = String(options.resourceType || "");
  if (!/^[a-f0-9-]{36}$/i.test(publicId) || !/^nkwasibwe-irhcf\/[a-z0-9-]{1,48}$/.test(folder) || !["authenticated", "private"].includes(deliveryType) || !ALLOWED_RESOURCE_TYPES.has(resourceType)) {
    throw Object.assign(new Error("Invalid direct-upload signing parameters."), { code: "MEDIA_UPLOAD_OPTIONS_INVALID" });
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder, overwrite: false, public_id: publicId, timestamp, type: deliveryType };
  const config = client.config();
  return {
    signature: client.utils.api_sign_request(params, config.api_secret),
    timestamp,
    folder,
    publicId,
    deliveryType,
    apiKey: config.api_key,
    cloudName: config.cloud_name,
    uploadUrl: `https://api.cloudinary.com/v1_1/${config.cloud_name}/${resourceType}/upload`,
    signedParams: params
  };
}

async function getUploadedAsset(publicId, resourceType, deliveryType = "authenticated") {
  if (!publicId || !ALLOWED_RESOURCE_TYPES.has(resourceType) || !["private", "authenticated"].includes(deliveryType)) {
    throw Object.assign(new Error("Invalid uploaded asset lookup."), { code: "MEDIA_OPTIONS_INVALID" });
  }
  const client = configureCloudinary();
  return client.api.resource(publicId, { resource_type: resourceType, type: deliveryType });
}

function getSignedDeliveryUrl(publicId, format, options = {}) {
  if (!publicId || typeof publicId !== "string") throw Object.assign(new Error("A Cloudinary public ID is required."), { code: "MEDIA_PUBLIC_ID_INVALID" });
  const resourceType = String(options.resourceType || "image");
  const deliveryType = String(options.deliveryType || "authenticated");
  if (!ALLOWED_RESOURCE_TYPES.has(resourceType) || !["private", "authenticated"].includes(deliveryType)) {
    throw Object.assign(new Error("Unsupported Cloudinary delivery options."), { code: "MEDIA_OPTIONS_INVALID" });
  }
  const client = configureCloudinary();
  const expiresAt = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(3600, Number(options.expiresInSeconds) || 600));
  return client.utils.private_download_url(publicId, String(format || "bin"), {
    resource_type: resourceType,
    type: deliveryType,
    expires_at: expiresAt,
    attachment: options.attachment === true
  });
}

function uploadBuffer(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return Promise.reject(Object.assign(new Error("A non-empty media buffer is required."), { code: "MEDIA_BUFFER_INVALID" }));
  }
  const resourceType = String(options.resourceType || "image");
  const deliveryType = String(options.deliveryType || "authenticated");
  if (!ALLOWED_RESOURCE_TYPES.has(resourceType) || !ALLOWED_DELIVERY_TYPES.has(deliveryType)) {
    return Promise.reject(Object.assign(new Error("Unsupported Cloudinary upload options."), { code: "MEDIA_OPTIONS_INVALID" }));
  }

  let client;
  try {
    client = configureCloudinary();
  } catch (error) {
    return Promise.reject(error);
  }

  const uploadOptions = {
    resource_type: resourceType,
    type: deliveryType,
    folder: String(options.folder || "nkwasibwe-irhcf").replace(/^\/+|\/+$/g, "").slice(0, 180),
    use_filename: false,
    unique_filename: true,
    overwrite: false,
    ...(options.format ? { format: String(options.format).slice(0, 12) } : {}),
    ...(options.publicId ? { public_id: String(options.publicId).slice(0, 180) } : {}),
    ...(options.tags ? { tags: options.tags.map(String).slice(0, 20) } : {})
  };

  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(uploadOptions, (error, result) => {
      if (error) return reject(error);
      if (!result || !result.public_id || !result.secure_url) {
        return reject(Object.assign(new Error("Cloudinary returned an incomplete upload result."), { code: "CLOUDINARY_UPLOAD_INCOMPLETE" }));
      }
      resolve({
        provider: "cloudinary",
        publicId: result.public_id,
        resourceType: result.resource_type,
        deliveryType: result.type,
        format: result.format || null,
        bytes: Number(result.bytes || buffer.length),
        width: result.width || null,
        height: result.height || null,
        duration: result.duration || null,
        secureUrl: result.secure_url
      });
    });
    Readable.from([buffer]).pipe(stream);
  });
}

async function deleteAsset(publicId, resourceType = "image", deliveryType = "upload") {
  if (!publicId || typeof publicId !== "string") {
    throw Object.assign(new Error("A Cloudinary public ID is required."), { code: "MEDIA_PUBLIC_ID_INVALID" });
  }
  if (!ALLOWED_RESOURCE_TYPES.has(resourceType) || !ALLOWED_DELIVERY_TYPES.has(deliveryType)) {
    throw Object.assign(new Error("Unsupported Cloudinary deletion options."), { code: "MEDIA_OPTIONS_INVALID" });
  }
  const client = configureCloudinary();
  return client.uploader.destroy(publicId, { resource_type: resourceType, type: deliveryType, invalidate: true });
}

module.exports = { getCloudinaryConfigStatus, configureCloudinary, createDirectUploadSignature, getUploadedAsset, uploadBuffer, getSignedDeliveryUrl, deleteAsset };
