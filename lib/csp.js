"use strict";

const crypto = require("node:crypto");

const THEME_INIT_SCRIPT = `(function(){try{var m=localStorage.getItem('leadglut-theme')||'system';var d=m==='dark'||(m==='system'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);var t=d?'dark':'light';var el=document.documentElement;el.setAttribute('data-theme',t);el.style.colorScheme=t;var p=window.location.pathname;if(p==='/'||p===''){var q=window.location.search||'';var c=document.cookie||'';var h=localStorage.getItem('leadglut_session_hint')==='1'||/(?:^|;[ ]*)(?:leadglut_ui_hint=1|lg_2fa_session=)/.test(c)||(/[?&]tab=/.test(q)&&!/[?&](?:auth=signin|signup=1)/.test(q));if(h){el.setAttribute('data-session-pending','1');}}}catch(e){}})();`;

function computeScriptSha256(scriptText = THEME_INIT_SCRIPT) {
  return `sha256-${crypto.createHash("sha256").update(String(scriptText || ""), "utf8").digest("base64")}`;
}

function resolveCspHeaderConfig(env = process.env) {
  const mode = String(env.CSP_MODE || "report-only").trim().toLowerCase() === "enforce"
    ? "enforce"
    : "report-only";
  const themeHash = computeScriptSha256(THEME_INIT_SCRIPT);

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self' https://api.razorpay.com https://sandbox.cashfree.com https://api.cashfree.com https://payments-test.cashfree.com https://payments.cashfree.com",
    // No blanket 'unsafe-inline' on scripts: allow self, hashed theme init, and verified third-party SDK origins.
    `script-src 'self' '${themeHash}' https://checkout.razorpay.com https://sdk.cashfree.com https://apis.google.com https://www.gstatic.com https://connect.facebook.net`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://api.razorpay.com https://lumberjack.razorpay.com https://sandbox.cashfree.com https://api.cashfree.com https://sdk.cashfree.com https://payments-test.cashfree.com https://payments.cashfree.com https://www.facebook.com",
    "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://sandbox.cashfree.com https://api.cashfree.com https://sdk.cashfree.com https://payments-test.cashfree.com https://payments.cashfree.com https://leadglut.firebaseapp.com https://*.firebaseapp.com",
    "report-uri /api/csp-report",
  ];

  const upgradeEnabled =
    String(env.DISABLE_UPGRADE_INSECURE_REQUESTS || "") !== "1" &&
    env.NODE_ENV === "production";
  if (mode === "enforce" && upgradeEnabled) {
    directives.push("upgrade-insecure-requests");
  }

  return {
    mode,
    headerName: mode === "enforce"
      ? "Content-Security-Policy"
      : "Content-Security-Policy-Report-Only",
    headerValue: directives.join("; "),
    upgradeHeaderValue: mode === "report-only" && upgradeEnabled ? "upgrade-insecure-requests" : null,
    themeHash,
  };
}

module.exports = {
  THEME_INIT_SCRIPT,
  computeScriptSha256,
  resolveCspHeaderConfig,
};
