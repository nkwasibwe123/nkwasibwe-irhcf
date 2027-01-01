"use strict";

function captureNccRawBody(req, res, buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError("Express JSON parser must provide raw request bytes.");
  req.rawBody = Buffer.from(buffer);
}

module.exports = { captureNccRawBody };
