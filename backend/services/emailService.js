const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465,
  auth: {
    user: (process.env.SMTP_USER || "").trim(),
    pass: (process.env.SMTP_PASS || "").trim(),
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

const sendAccountCreatedEmail = async ({ email, name }) => {
  await transporter.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: "Xtreme360 Account Created",
    text: `Hi ${name || "User"}, your account has been created successfully.`,
    html: `<p>Hi <b>${name || "User"}</b>, your account has been created successfully.</p>`,
  });
};

/** Plain notification email (Super Admin alerts, license reminders). */
const sendNotificationEmail = async ({ to, subject, text, html }) => {
  await transporter.sendMail({ from: process.env.SMTP_FROM, to, subject, text, html: html || `<p>${text}</p>` });
};

const verifyEmailTransport = async () => {
  await transporter.verify();
};

module.exports = {
  sendOtpEmail,
  sendAccountCreatedEmail,
  sendNotificationEmail,
  verifyEmailTransport,
};
