const jwt = require("jsonwebtoken");
const { sendError } = require("../utils/response");
const { isTokenBlacklisted } = require("../utils/tokenBlacklist");

const authMiddleware = (req, res, next) => {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    return sendError(res, { statusCode: 401, message: "Unauthorized" });
  }

  if (isTokenBlacklisted(token)) {
    return sendError(res, { statusCode: 401, message: "Invalid or expired token" });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    req.token = token;
    next();
  } catch (error) {
    return sendError(res, { statusCode: 401, message: "Invalid or expired token" });
  }
};

module.exports = authMiddleware;
