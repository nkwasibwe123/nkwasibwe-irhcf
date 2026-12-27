"use strict";

function requirePlatformOwner(req, res, next) {
  if (req.user?.is_owner !== true) {
    return res.status(403).json({
      success: false,
      code: "PLATFORM_OWNER_REQUIRED",
      error: "This operation is restricted to the verified platform owner."
    });
  }
  return next();
}

module.exports = { requirePlatformOwner };
