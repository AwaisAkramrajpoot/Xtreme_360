const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const sendOtpEmail = async ({ email, otp, purpose = "verification" }) => {
  const subject = purpose === "reset" ? "Xtreme360 Password Reset OTP" : "Xtreme360 Account Verification OTP";

  await transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject,
    text: `Your OTP is ${otp}. It will expire in 10 minutes.`,
    html: `<p>Your OTP is <b>${otp}</b>. It will expire in 10 minutes.</p>`,
  });
};

module.exports = {
  sendOtpEmail,
};
