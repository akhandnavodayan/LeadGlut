"use client";

import { Float } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Suspense, useRef } from "react";
import type { Mesh } from "three";

function Orb() {
  const orb = useRef<Mesh>(null);

  useFrame(({ pointer }) => {
    if (!orb.current) return;
    orb.current.rotation.y += (pointer.x * 0.18 - orb.current.rotation.y) * 0.025;
    orb.current.rotation.x += (-pointer.y * 0.14 - orb.current.rotation.x) * 0.025;
  });

  return (
    <Float speed={1.15} rotationIntensity={0.13} floatIntensity={0.2}>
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
        <Orb />
      </Suspense>
    </Canvas>
  );
}
