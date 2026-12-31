"use client";

import { Float } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Component, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import type { Mesh } from "three";

export function detectWebGLSupport(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("experimental-webgl");
    if (!gl) return false;
    const loseExt = (gl as WebGLRenderingContext).getExtension?.("WEBGL_lose_context");
    loseExt?.loseContext();
    return true;
  } catch {
    return false;
  }
}

class WebGLErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode; onError?: () => void },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch() {
    this.props.onError?.();
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function SageOrbFallback() {
  return <div className="sage-orb-fallback" aria-hidden="true" />;
}

function Orb({ reducedMotion }: { reducedMotion: boolean }) {
  const orb = useRef<Mesh>(null);

  useFrame(({ pointer }) => {
    if (reducedMotion || !orb.current) return;
    orb.current.rotation.y += (pointer.x * 0.18 - orb.current.rotation.y) * 0.025;
    orb.current.rotation.x += (-pointer.y * 0.14 - orb.current.rotation.x) * 0.025;
  });

  return (
    <Float
      speed={reducedMotion ? 0 : 1.15}
      rotationIntensity={reducedMotion ? 0 : 0.13}
      floatIntensity={reducedMotion ? 0 : 0.2}
    >
      <mesh ref={orb}>
        <sphereGeometry args={[1.35, 64, 64]} />
        <meshPhysicalMaterial
          color="#bfdcba"
          roughness={0.08}
          metalness={0.01}
          transmission={0.92}
          thickness={0.42}
          ior={1.18}
          clearcoat={0.85}
          clearcoatRoughness={0.05}
        />
      </mesh>
      <mesh scale={0.82}>
        <sphereGeometry args={[1.35, 48, 48]} />
        <meshStandardMaterial
          color="#83ad89"
          roughness={0.28}
          metalness={0.04}
          transparent
          opacity={0.2}
        />
      </mesh>
    </Float>
  );
}

export default function SageOrbCanvas() {
  const [reducedMotion, setReducedMotion] = useState(false);
  const [webglReady, setWebglReady] = useState<boolean | null>(null);

  useEffect(() => {
    setWebglReady(detectWebGLSupport());
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  if (webglReady !== true) {
    return <SageOrbFallback />;
  }

  return (
    <WebGLErrorBoundary fallback={<SageOrbFallback />} onError={() => setWebglReady(false)}>
      <Canvas
        camera={{ position: [0, 0, 4.8], fov: 42 }}
        dpr={[1, 1.5]}
        gl={{
          alpha: true,
          antialias: true,
          powerPreference: "default",
          failIfMajorPerformanceCaveat: false,
        }}
        onCreated={({ gl }) => {
          gl.domElement?.addEventListener?.(
            "webglcontextlost",
            (event) => {
              event.preventDefault();
              setWebglReady(false);
            },
            { once: true },
          );
        }}
        aria-hidden="true"
      >
        <ambientLight intensity={1.6} />
        <directionalLight position={[3, 4, 5]} intensity={3} color="#fff9ed" />
        <pointLight position={[-3, -2, 2]} intensity={2} color="#91c89f" />
        <Suspense fallback={null}>
          <Orb reducedMotion={reducedMotion} />
        </Suspense>
      </Canvas>
    </WebGLErrorBoundary>
  );
}
