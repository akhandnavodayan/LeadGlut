import { ImageResponse } from "next/og";

export const size = {
  width: 180,
  height: 180,
};
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          position: "relative",
          borderRadius: 40,
          background: "#0f172a",
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 51,
            top: 48,
            width: 25,
            height: 84,
            background: "#ffffff",
            display: "flex",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 51,
            top: 110,
            width: 79,
            height: 22,
            background: "#ffffff",
            display: "flex",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: 107,
            top: 45,
            width: 28,
            height: 28,
            borderRadius: 999,
            background: "#22c55e",
            display: "flex",
          }}
        />
      </div>
    ),
    { ...size },
  );
}
