import { ImageResponse } from "next/og";

export function renderSocialCardImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "linear-gradient(135deg, #0e0f17 0%, #151724 55%, #1e1b4b 100%)",
          color: "#f1f5f9",
          fontFamily: "sans-serif",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <div
              style={{
                width: "52px",
                height: "52px",
                borderRadius: "14px",
                background: "#0f172a",
                border: "1px solid rgba(255, 255, 255, 0.16)",
                display: "flex",
                position: "relative",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  left: "15px",
                  top: "14px",
                  width: "7px",
                  height: "24px",
                  background: "#ffffff",
                  display: "flex",
                }}
              />
              <div
                style={{
                  position: "absolute",
                  left: "15px",
                  top: "32px",
                  width: "22px",
                  height: "6px",
                  background: "#ffffff",
                  display: "flex",
                }}
              />
              <div
                style={{
                  position: "absolute",
                  left: "31px",
                  top: "13px",
                  width: "8px",
                  height: "8px",
                  borderRadius: "999px",
                  background: "#22c55e",
                  display: "flex",
                }}
              />
            </div>
            <span style={{ fontSize: "30px", fontWeight: 700, letterSpacing: "-0.03em" }}>
              leadglut
            </span>
          </div>
          <div
            style={{
              display: "flex",
              padding: "10px 20px",
              borderRadius: "999px",
              border: "1px solid rgba(165, 180, 252, 0.35)",
              background: "rgba(124, 110, 255, 0.16)",
              color: "#c7d2fe",
              fontSize: "20px",
              fontWeight: 600,
            }}
          >
            From INR 1 / lead
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "960px" }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: "62px",
              fontWeight: 700,
              lineHeight: 1.08,
              letterSpacing: "-0.035em",
              color: "#ffffff",
            }}
          >
            <span>Verified local business leads.</span>
            <span style={{ color: "#a5b4fc" }}>Ready for WhatsApp &amp; CRM.</span>
          </div>
          <div
            style={{
              display: "flex",
              fontSize: "25px",
              lineHeight: 1.4,
              color: "#cbd5e1",
              maxWidth: "860px",
            }}
          >
            Discover Google Maps leads across India, audit websites, manage follow-ups, and automate outreach in one workspace.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(199, 210, 254, 0.18)",
            paddingTop: "24px",
            fontSize: "20px",
            color: "#94a3b8",
          }}
        >
          <span>Google Maps Lead Finder · Agency CRM · WhatsApp &amp; SMS</span>
          <span style={{ color: "#e2e8f0", fontWeight: 600 }}>leadglut.in</span>
        </div>
      </div>
    ),
    { width: 1200, height: 630 },
  );
}
