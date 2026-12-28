"use strict";

function isAdminEmail(email, env = process.env) {
  const allowedEmails = (env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return Boolean(email && allowedEmails.includes(email.toLowerCase()));
}

function isVerifiedAdmin(user, env = process.env) {
  return user?.email_verified === true && isAdminEmail(user.email, env);
}

module.exports = { isAdminEmail, isVerifiedAdmin };
