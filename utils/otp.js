const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();

const getOtpExpiry = (minutes = 10) => {
  const now = new Date();
  return new Date(now.getTime() + minutes * 60 * 1000);
};

module.exports = {
  generateOtp,
  getOtpExpiry,
};
