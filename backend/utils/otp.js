const generateOtp = () => Math.floor(10000 + Math.random() * 90000).toString();

const getOtpExpiry = (minutes = 10) => {
  const now = new Date();
  return new Date(now.getTime() + minutes * 60 * 1000);
};

module.exports = {
  generateOtp,
  getOtpExpiry,
};

