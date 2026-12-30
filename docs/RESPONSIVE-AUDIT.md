# Responsive Container Query & 400% Zoom Audit

## 1. Container Queries (`250px`, `400px`, `800px` Card Widths)
Page layouts use viewport `@media` queries, while reusable card shells (`.stat-card`, `.wallet-card`, `.lead-result`, `.saved-lead-row`) declare `container-type: inline-size` in [app/globals.css](../app/globals.css):
- **≤ 339px (`250px` sidebars/narrow grids):** Stack actions vertically (`flex-direction: column`) and scale numeric headings so text never clips.
- **340px – 679px (`400px` split columns):** Wrap pill actions and secondary controls cleanly (`flex-wrap: wrap`).
- **≥ 680px (`800px` full-width main list):** Keep horizontal single-row alignment with comfortable spacing (`gap: 16px`).

## 2. 400% Zoom (`1280px` at 400% = `320px` CSS Viewport)
Checked CSS layout constraints across primary user flows at `320px`:
1. **Landing & Login Modal (`/`, `/login`):** `overflow-x: clip`, `clamp(26px, 8vw, 34px)` hero/heading wrap, and fluid `calc(100vw - 16px)` auth card keep email, Google, and Passkey sign-in buttons readable without sideways scrolling.
2. **Main App Workspace (`Find Leads`, `Saved Leads`, `Outreach`, `Settings`):** Fluid flex wrapping on `.dashboard-header`, `.header-actions`, `.finder-studio-head`, and `.saved-toolbar-top` preserves 44px touch/click targets without clipping.
3. **Wallet Top-Up & Checkout (`WalletPage` / Razorpay Modal):** Stacked `.wallet-hero` and full-width `.recharge-card input` let users enter amount, apply coupons, and initiate checkout cleanly at `320px`.
*(Wide multi-column analytics tables keep localized horizontal table scroll while page chrome stays locked to 320px width.)*
