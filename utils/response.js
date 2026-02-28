const sendSuccess = (res, { statusCode = 200, message = "Success", data = {} }) => {
  return res.status(statusCode).json({
    statusCode,
    success: true,
    message,
    data,
  });
};

const sendError = (res, { statusCode = 400, message = "Bad request", data = null }) => {
  return res.status(statusCode).json({
    statusCode,
    success: false,
    message,
    data,
  });
};

module.exports = {
  sendSuccess,
  sendError,
};
