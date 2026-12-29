"use client";

import { Float } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Suspense, useEffect, useRef, useState } from "react";
import type { Mesh } from "three";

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

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  return (
    <Canvas
      camera={{ position: [0, 0, 4.8], fov: 42 }}
      dpr={[1, 1.5]}
      gl={{ alpha: true, antialias: true }}
      aria-hidden="true"
    >
      <ambientLight intensity={1.6} />
      <directionalLight position={[3, 4, 5]} intensity={3} color="#fff9ed" />
      <pointLight position={[-3, -2, 2]} intensity={2} color="#91c89f" />
      <Suspense fallback={null}>
        <Orb reducedMotion={reducedMotion} />
      </Suspense>
    </Canvas>
  );
}
