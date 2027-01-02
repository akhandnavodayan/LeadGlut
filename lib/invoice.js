"use strict";

const { escapeHtml } = require("./html-escape");

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function validateGstin(input) {
  if (input === undefined) return undefined;
  if (input === null || input === "") return null;
  if (typeof input !== "string") return { error: "Enter a valid 15-character GSTIN." };
  const cleaned = input.trim().toUpperCase();
  if (!cleaned) return null;
  if (!GSTIN_REGEX.test(cleaned)) {
    return { error: "GSTIN must follow the standard 15-character format (e.g. 09AABCU9603R1ZM)." };
  }
  return cleaned;
}

function calculateGstBreakup(totalPaise, gstRatePercent = 18) {
  const safeTotal = Math.max(0, Math.round(Number(totalPaise || 0)));
  const divisor = 1 + gstRatePercent / 100;
  const taxablePaise = Math.round(safeTotal / divisor);
  const gstPaise = safeTotal - taxablePaise;
  const cgstPaise = Math.floor(gstPaise / 2);
  const sgstPaise = gstPaise - cgstPaise;
  return {
    totalPaise: safeTotal,
    taxablePaise,
    gstPaise,
    cgstPaise,
    sgstPaise,
    gstRatePercent,
  };
}

function formatInr(paise) {
  return `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function resolvePaymentStatusLabel({
  paymentStatusLabel,
  paymentMethod,
  txType,
  orderId,
  paymentId,
}) {
  if (typeof paymentStatusLabel === "string" && paymentStatusLabel.trim()) {
    return paymentStatusLabel.trim();
  }
  const method = String(paymentMethod || "").trim().toLowerCase();
  const type = String(txType || "").trim().toLowerCase();
  const ord = String(orderId || "").trim().toLowerCase();
  const pay = String(paymentId || "").trim().toLowerCase();

  if (ord.startsWith("manual_upi:") || pay.startsWith("manual_upi_utr:") || method.includes("upi")) {
    return "Paid via UPI";
  }
  if (
    type === "referral_bonus" ||
    type === "first_recharge_bonus" ||
    type === "welcome_bonus" ||
    type === "coupon" ||
    type === "promo" ||
    type === "admin_credit"
  ) {
    return "Credited to Wallet";
  }
  if (
    method.includes("cashfree") ||
    pay.startsWith("cf_pay_") ||
    pay.startsWith("cf_subpay_") ||
    ord.startsWith("cf_ord_")
  ) {
    return "Paid via Cashfree";
  }
  if (method === "razorpay" || pay.startsWith("pay_")) {
    return "Paid via Razorpay";
  }
  return "Paid via UPI";
}

function renderGstInvoiceHtml({
  invoiceNumber,
  issuedAtIso,
  paymentId,
  orderId,
  paymentMethod,
  txType,
  paymentStatusLabel,
  amountPaise,
  buyerName,
  buyerCompany,
  buyerEmail,
  buyerGstin,
  buyerAddress,
  sellerName = "Webglut / LeadGlut",
  sellerGstin = process.env.LEADGLUT_SELLER_GSTIN || "Unregistered / MSME Supplier",
  sellerAddress = process.env.LEADGLUT_SELLER_ADDRESS || "Lucknow, Uttar Pradesh, India",
}) {
  const gst = calculateGstBreakup(amountPaise, 18);
  const dateText = issuedAtIso
    ? new Date(issuedAtIso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : new Date().toLocaleDateString("en-IN");
  const resolvedPaymentStatus = resolvePaymentStatusLabel({
    paymentStatusLabel,
    paymentMethod,
    txType,
    orderId,
    paymentId,
  });
  const isManualUpi = String(orderId || "").toLowerCase().startsWith("manual_upi:") ||
    String(paymentId || "").toLowerCase().startsWith("manual_upi_utr:");
  const utrRef = String(orderId || "").startsWith("manual_upi:")
    ? String(orderId).slice("manual_upi:".length)
    : String(paymentId || "").startsWith("manual_upi_utr:")
      ? String(paymentId).slice("manual_upi_utr:".length)
      : null;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Tax Invoice ${escapeHtml(invoiceNumber)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; margin: 0; padding: 32px; background: #f8fafc; }
  .sheet { max-width: 760px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 36px; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 18px; margin-bottom: 24px; }
  h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: -0.02em; }
  .muted { color: #64748b; font-size: 13px; line-height: 1.5; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 24px; }
  .box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px; font-size: 13px; line-height: 1.55; }
  .box h3 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  th { text-align: left; padding: 10px 12px; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; font-weight: 600; }
  td { padding: 12px; border-bottom: 1px solid #e2e8f0; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .summary { width: 320px; margin-left: auto; margin-top: 18px; }
  .summary td { padding: 6px 8px; border-bottom: 1px solid #f1f5f9; }
  .total-row td { font-weight: 700; font-size: 15px; border-top: 2px solid #0f172a; border-bottom: none; padding-top: 10px; }
  .actions { margin-top: 28px; display: flex; justify-content: space-between; align-items: center; }
  .print-btn { background: #0f172a; color: #fff; border: none; border-radius: 8px; padding: 10px 18px; font-weight: 600; cursor: pointer; }
  @media print { body { background: #fff; padding: 0; } .sheet { border: none; padding: 0; } .actions button { display: none; } }
</style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div>
        <h1>TAX INVOICE</h1>
        <div class="muted"><strong>${escapeHtml(sellerName)}</strong><br />GSTIN: ${escapeHtml(sellerGstin)}<br />${escapeHtml(sellerAddress)}</div>
      </div>
      <div style="text-align:right">
        <div class="muted"><strong>Invoice No:</strong> ${escapeHtml(invoiceNumber)}<br /><strong>Date:</strong> ${escapeHtml(dateText)}<br />${
          isManualUpi && utrRef
            ? `<strong>UPI Ref (UTR):</strong> ${escapeHtml(utrRef)}<br /><strong>Method:</strong> UPI`
            : `<strong>Order ID:</strong> ${escapeHtml(orderId || "-")}<br /><strong>Payment ID:</strong> ${escapeHtml(paymentId || "-")}`
        }</div>
      </div>
    </div>
    <div class="grid">
      <div class="box">
        <h3>Billed To</h3>
        <strong>${escapeHtml(buyerCompany || buyerName || "LeadGlut Customer")}</strong><br />
        ${buyerCompany && buyerName ? `Attn: ${escapeHtml(buyerName)}<br />` : ""}
        ${buyerEmail ? `${escapeHtml(buyerEmail)}<br />` : ""}
        ${buyerGstin ? `<strong>GSTIN:</strong> ${escapeHtml(buyerGstin)}<br />` : "Consumer / Unregistered<br />"}
        ${buyerAddress ? escapeHtml(buyerAddress) : ""}
      </div>
      <div class="box">
        <h3>Service Summary</h3>
        Prepaid Lead Discovery & Outreach Credits (SAC 998314)<br />
        Payment Status: <strong>${escapeHtml(resolvedPaymentStatus)}</strong>
      </div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Description</th>
          <th>SAC</th>
          <th class="num">Taxable Value</th>
          <th class="num">CGST (9%)</th>
          <th class="num">SGST (9%)</th>
          <th class="num">Total</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>LeadGlut Wallet Credits Top-Up</td>
          <td>998314</td>
          <td class="num">${formatInr(gst.taxablePaise)}</td>
          <td class="num">${formatInr(gst.cgstPaise)}</td>
          <td class="num">${formatInr(gst.sgstPaise)}</td>
          <td class="num">${formatInr(gst.totalPaise)}</td>
        </tr>
      </tbody>
    </table>
    <table class="summary">
      <tr><td>Taxable Value</td><td class="num">${formatInr(gst.taxablePaise)}</td></tr>
      <tr><td>CGST (9%)</td><td class="num">${formatInr(gst.cgstPaise)}</td></tr>
      <tr><td>SGST (9%)</td><td class="num">${formatInr(gst.sgstPaise)}</td></tr>
      <tr class="total-row"><td>Total Paid (INR)</td><td class="num">${formatInr(gst.totalPaise)}</td></tr>
    </table>
    <div class="actions">
      <div class="muted">Computer-generated tax invoice — no signature required.</div>
      <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
    </div>
  </div>
</body>
</html>`;
}

module.exports = {
  calculateGstBreakup,
  renderGstInvoiceHtml,
  validateGstin,
};
