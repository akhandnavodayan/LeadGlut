import { useId } from "react";
import { Headset } from "lucide-react";

export type CustomIconProps = {
  size?: number;
  className?: string;
};

export function InstagramGlyph({ size = 14, className }: CustomIconProps) {
  return (
    <svg
      className={className ? `instagram-glyph ${className}` : "instagram-glyph"}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M 16 3 C 8.83 3 3 8.83 3 16 L 3 34 C 3 41.17 8.83 47 16 47 L 34 47 C 41.17 47 47 41.17 47 34 L 47 16 C 47 8.83 41.17 3 34 3 L 16 3 z M 37 11 C 38.1 11 39 11.9 39 13 C 39 14.1 38.1 15 37 15 C 35.9 15 35 14.1 35 13 C 35 11.9 35.9 11 37 11 z M 25 14 C 31.07 14 36 18.93 36 25 C 36 31.07 31.07 36 25 36 C 18.93 36 14 31.07 14 25 C 14 18.93 18.93 14 25 14 z M 25 16 C 20.04 16 16 20.04 16 25 C 16 29.96 20.04 34 25 34 C 29.96 34 34 29.96 34 25 C 34 20.04 29.96 16 25 16 z" />
    </svg>
  );
}

export function WhatsAppGlyph({ size = 14, className }: CustomIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M25,2C12.318,2,2,12.318,2,25c0,3.96,1.023,7.854,2.963,11.29L2.037,46.73c-0.096,0.343-0.003,0.711,0.245,0.966 C2.473,47.893,2.733,48,3,48c0.08,0,0.161-0.01,0.24-0.029l10.896-2.699C17.463,47.058,21.21,48,25,48c12.682,0,23-10.318,23-23 S37.682,2,25,2z M36.57,33.116c-0.492,1.362-2.852,2.605-3.986,2.772c-1.018,0.149-2.306,0.213-3.72-0.231 c-0.857-0.27-1.957-0.628-3.366-1.229c-5.923-2.526-9.791-8.415-10.087-8.804C15.116,25.235,13,22.463,13,19.594 s1.525-4.28,2.067-4.864c0.542-0.584,1.181-0.73,1.575-0.73s0.787,0.005,1.132,0.021c0.363,0.018,0.85-0.137,1.329,1.001 c0.492,1.168,1.673,4.037,1.819,4.33c0.148,0.292,0.246,0.633,0.05,1.022c-0.196,0.389-0.294,0.632-0.59,0.973 s-0.62,0.76-0.886,1.022c-0.296,0.291-0.603,0.606-0.259,1.19c0.344,0.584,1.529,2.493,3.285,4.039 c2.255,1.986,4.158,2.602,4.748,2.894c0.59,0.292,0.935,0.243,1.279-0.146c0.344-0.39,1.476-1.703,1.869-2.286 s0.787-0.487,1.329-0.292c0.542,0.194,3.445,1.604,4.035,1.896c0.59,0.292,0.984,0.438,1.132,0.681 C37.062,30.587,37.062,31.755,36.57,33.116z" />
    </svg>
  );
}

export function HomeGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M 25 1.0507812 C 24.7825 1.0507812 24.565859 1.1197656 24.380859 1.2597656 L 1.3808594 19.210938 C 0.95085938 19.550938 0.8709375 20.179141 1.2109375 20.619141 C 1.5509375 21.049141 2.1791406 21.129062 2.6191406 20.789062 L 4 19.710938 L 4 46 C 4 46.55 4.45 47 5 47 L 19 47 L 19 29 L 31 29 L 31 47 L 45 47 C 45.55 47 46 46.55 46 46 L 46 19.710938 L 47.380859 20.789062 C 47.570859 20.929063 47.78 21 48 21 C 48.3 21 48.589063 20.869141 48.789062 20.619141 C 49.129063 20.179141 49.049141 19.550938 48.619141 19.210938 L 25.619141 1.2597656 C 25.434141 1.1197656 25.2175 1.0507812 25 1.0507812 z M 35 5 L 35 6.0507812 L 41 10.730469 L 41 5 L 35 5 z" />
    </svg>
  );
}

export function SearchGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M 21 3 C 11.601563 3 4 10.601563 4 20 C 4 29.398438 11.601563 37 21 37 C 24.355469 37 27.460938 36.015625 30.09375 34.34375 L 42.375 46.625 L 46.625 42.375 L 34.5 30.28125 C 36.679688 27.421875 38 23.878906 38 20 C 38 10.601563 30.398438 3 21 3 Z M 21 7 C 28.199219 7 34 12.800781 34 20 C 34 27.199219 28.199219 33 21 33 C 13.800781 33 8 27.199219 8 20 C 8 12.800781 13.800781 7 21 7 Z" />
    </svg>
  );
}

export function HeartGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M 25 47.300781 L 24.359375 46.769531 C 23.144531 45.753906 21.5 44.652344 19.59375 43.378906 C 12.167969 38.40625 2 31.601563 2 20 C 2 12.832031 7.832031 7 15 7 C 18.894531 7 22.542969 8.734375 25 11.699219 C 27.457031 8.734375 31.105469 7 35 7 C 42.167969 7 48 12.832031 48 20 C 48 31.601563 37.832031 38.40625 30.40625 43.378906 C 28.5 44.652344 26.855469 45.753906 25.640625 46.769531 Z" />
    </svg>
  );
}

export function WalletGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M 34.71875 3.03125 C 33.976563 3.03125 33.101563 3.183594 31.90625 3.5 C 28.898438 4.292969 11.261719 9.171875 11 9.25 C 8.382813 10.234375 6.726563 11.203125 5.6875 12.34375 C 6.90625 11.519531 8.359375 11 10 11 L 38 11 L 38 7.65625 C 38 6.039063 37.988281 3.03125 34.71875 3.03125 Z M 10 13 C 6.28125 13 4 16.496094 4 19 L 4 40.375 C 4 43.472656 6.527344 46 9.625 46 L 40.375 46 C 43.472656 46 46 43.472656 46 40.375 L 46 18.84375 C 46 15.785156 43.140625 13 40 13 Z M 38.5 27 C 39.878906 27 41 28.117188 41 29.5 C 41 30.882813 39.878906 32 38.5 32 C 37.117188 32 36 30.882813 36 29.5 C 36 28.117188 37.117188 27 38.5 27 Z" />
    </svg>
  );
}

export function ProfileGlyph({ size = 18, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M 25 2.0078125 C 12.309296 2.0078125 2.0000002 12.317108 2 25.007812 C 2 37.112262 11.38131 47.043195 23.259766 47.935547 C 23.283185 47.93745 23.306613 47.939576 23.330078 47.941406 C 23.882405 47.981205 24.437631 48.007812 25 48.007812 C 25.562369 48.007812 26.117595 47.981205 26.669922 47.941406 C 26.693387 47.939576 26.716815 47.93745 26.740234 47.935547 C 38.61869 47.043195 48 37.112262 48 25.007812 C 48 12.317108 37.690704 2.0078125 25 2.0078125 z M 25 4.0078125 C 36.609824 4.0078125 46 13.397988 46 25.007812 C 46 30.739515 43.704813 35.924072 39.990234 39.710938 C 38.401074 38.55372 36.437194 37.863387 34.677734 37.246094 C 32.593734 36.516094 30.622172 35.824094 30.076172 34.621094 C 29.990172 33.594094 29.997859 32.792094 30.005859 31.871094 L 30.007812 31.480469 C 30.895813 30.635469 32.012531 28.852078 32.394531 27.205078 C 33.054531 26.853078 33.861516 26.009281 34.103516 23.988281 C 34.224516 22.985281 33.939062 22.2085 33.539062 21.6875 C 34.079062 19.8325 35.153484 15.136469 33.271484 12.105469 C 32.475484 10.824469 31.274313 10.016266 29.695312 9.6972656 C 28.808312 8.5992656 27.134484 8 24.896484 8 C 21.495484 8.063 19.002234 9.1047031 17.490234 11.095703 C 15.707234 13.445703 15.370328 16.996297 16.486328 21.654297 C 16.073328 22.175297 15.775438 22.963328 15.898438 23.986328 C 16.141438 26.007328 16.945469 26.851125 17.605469 27.203125 C 17.987469 28.852125 19.103188 30.635469 19.992188 31.480469 L 19.994141 31.861328 C 20.002141 32.786328 20.009828 33.590094 19.923828 34.621094 C 19.375828 35.827094 17.394781 36.526625 15.300781 37.265625 C 13.551886 37.88319 11.599631 38.574586 10.013672 39.716797 C 6.2962191 35.929504 4 30.742023 4 25.007812 C 4.0000002 13.397989 13.390176 4.0078125 25 4.0078125 z" />
    </svg>
  );
}

export function SettingsGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M47.16,21.221l-5.91-0.966c-0.346-1.186-0.819-2.326-1.411-3.405l3.45-4.917c0.279-0.397,0.231-0.938-0.112-1.282 l-3.889-3.887c-0.347-0.346-0.893-0.391-1.291-0.104l-4.843,3.481c-1.089-0.602-2.239-1.08-3.432-1.427l-1.031-5.886 C28.607,2.35,28.192,2,27.706,2h-5.5c-0.49,0-0.908,0.355-0.987,0.839l-0.956,5.854c-1.2,0.345-2.352,0.818-3.437,1.412l-4.83-3.45 c-0.399-0.285-0.942-0.239-1.289,0.106L6.82,10.648c-0.343,0.343-0.391,0.883-0.112,1.28l3.399,4.863 c-0.605,1.095-1.087,2.254-1.438,3.46l-5.831,0.971c-0.482,0.08-0.836,0.498-0.836,0.986v5.5c0,0.485,0.348,0.9,0.825,0.985 l5.831,1.034c0.349,1.203,0.831,2.362,1.438,3.46l-3.441,4.813c-0.284,0.397-0.239,0.942,0.106,1.289l3.888,3.891 c0.343,0.343,0.884,0.391,1.281,0.112l4.87-3.411c1.093,0.601,2.248,1.078,3.445,1.424l0.976,5.861C21.3,47.647,21.717,48,22.206,48 h5.5c0.485,0,0.9-0.348,0.984-0.825l1.045-5.89c1.199-0.353,2.348-0.833,3.43-1.435l4.905,3.441 c0.398,0.281,0.938,0.232,1.282-0.111l3.888-3.891c0.346-0.347,0.391-0.894,0.104-1.292l-3.498-4.857 c0.593-1.08,1.064-2.222,1.407-3.408l5.918-1.039c0.479-0.084,0.827-0.5,0.827-0.985v-5.5C47.999,21.718,47.644,21.3,47.16,21.221z M25,32c-3.866,0-7-3.134-7-7c0-3.866,3.134-7,7-7s7,3.134,7,7C32,28.866,28.866,32,25,32z" />
    </svg>
  );
}

export function NotificationGlyph({ size = 15, className }: CustomIconProps) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 50 50" fill="currentColor" aria-hidden="true">
      <path d="M 25 0 C 22.792969 0 21 1.792969 21 4 C 21 6.207031 22.792969 8 25 8 C 27.207031 8 29 6.207031 29 4 C 29 1.792969 27.207031 0 25 0 Z M 19.375 6.09375 C 14.804688 8.050781 12 12.457031 12 18 C 12 29 8.199219 31.761719 5.9375 33.40625 C 4.933594 34.132813 4 34.808594 4 36 C 4 40.207031 10.28125 42 25 42 C 39.71875 42 46 40.207031 46 36 C 46 34.808594 45.066406 34.132813 44.0625 33.40625 C 41.800781 31.761719 38 29 38 18 C 38 12.441406 35.199219 8.046875 30.625 6.09375 C 29.769531 8.367188 27.566406 10 25 10 C 22.433594 10 20.230469 8.363281 19.375 6.09375 Z M 19 43.875 C 19 43.914063 19 43.960938 19 44 C 19 47.308594 21.691406 50 25 50 C 28.308594 50 31 47.308594 31 44 C 31 43.960938 31 43.914063 31 43.875 C 29.117188 43.953125 27.117188 44 25 44 C 22.882813 44 20.882813 43.953125 19 43.875 Z" />
    </svg>
  );
}

export function ContactGlyph({ size = 15, className }: CustomIconProps) {
  return <Headset size={size} strokeWidth={1.85} className={className} aria-hidden="true" />;
}

export function getTimeGreeting(hour = new Date().getHours()) {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  if (hour < 21) return "Good evening";
  return "Good night";
}

export function BrandMark({ size = 28, className }: CustomIconProps) {
  return (
    <svg
      className={className ? `brand-mark-svg ${className}` : "brand-mark-svg"}
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
    >
      <rect className="brand-mark-rect" width="128" height="128" rx="28" fill="#0f172a" />
      <path className="brand-mark-l" d="M36 34h18v44h38v16H36V34z" fill="#ffffff" />
      <circle className="brand-mark-dot" cx="86" cy="42" r="10" fill="#22c55e" />
    </svg>
  );
}

function LeadGlutEmblem({ size = 30, className }: CustomIconProps) {
  const uid = useId().replace(/:/g, "");
  const gradId = `lg-emblem-grad-${uid}`;
  const sheenId = `lg-emblem-sheen-${uid}`;
  return (
    <svg
      className={className ? `leadglut-emblem ${className}` : "leadglut-emblem"}
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="3" x2="32" y2="33" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--lg-logo-bg-start, #5b4cf5)" />
          <stop offset="100%" stopColor="var(--lg-logo-bg-end, #7c6eff)" />
        </linearGradient>
        <linearGradient id={sheenId} x1="6" y1="4" x2="26" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="rgba(255,255,255,0.28)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0)" />
        </linearGradient>
      </defs>
      <rect
        className="lg-emblem-frame"
        x="1.5"
        y="1.5"
        width="33"
        height="33"
        rx="10.5"
        fill={`url(#${gradId})`}
        stroke="var(--lg-logo-border, rgba(91, 76, 245, 0.25))"
        strokeWidth="1.2"
      />
      <rect
        x="2"
        y="2"
        width="32"
        height="16"
        rx="10"
        fill={`url(#${sheenId})`}
      />
      <path
        d="M11 10.5h4.2v11.3h10.3v4H11V10.5z"
        fill="var(--lg-logo-glyph, #ffffff)"
      />
      <circle
        cx="24.5"
        cy="12.5"
        r="5.2"
        fill="var(--lg-logo-dot-ring, rgba(34, 197, 94, 0.28))"
      />
      <circle
        cx="24.5"
        cy="12.5"
        r="3.1"
        fill="var(--lg-logo-dot, #22c55e)"
      />
    </svg>
  );
}

export function SidebarLogo() {
  return (
    <div className="logo sidebar-brand-logo" aria-label="LeadGlut home">
      <LeadGlutEmblem size={30} className="sidebar-brand-cube" />
      <span className="logo-wordmark">
        Lead<em>Glut</em>
      </span>
    </div>
  );
}

export function Logo() {
  return (
    <div className="logo" aria-label="LeadGlut home">
      <LeadGlutEmblem size={28} />
      <span className="logo-wordmark">
        Lead<em>Glut</em>
      </span>
    </div>
  );
}
