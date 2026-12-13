import React, { useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import * as THREE from "three";
import type { AssistantState } from "@/types/index";

interface NeuralCoreProps {
  state: AssistantState;
  audioLevel: number;
  waveformBins?: number[];
}

interface StatePalette {
  core: string;
  ring: string;
  accent: string;
  halo: string;
  speed: number;
  pulse: number;
  emissiveBase: number;
}

const STATE_PALETTE: Record<AssistantState, StatePalette> = {
  idle: {
    core: "#00d8ff",
    ring: "#0ea5e9",
    accent: "#38bdf8",
    halo: "#0284c7",
    speed: 0.45,
    pulse: 0.045,
    emissiveBase: 1.25,
  },
  listening: {
    core: "#22d3ee",
    ring: "#00f0ff",
    accent: "#67e8f9",
    halo: "#06b6d4",
    speed: 1.05,
    pulse: 0.09,
    emissiveBase: 1.75,
  },
  thinking: {
    core: "#38bdf8",
    ring: "#818cf8",
    accent: "#7dd3fc",
    halo: "#6366f1",
    speed: 2.35,
    pulse: 0.075,
    emissiveBase: 1.9,
  },
  speaking: {
    core: "#00f0ff",
    ring: "#38bdf8",
    accent: "#a5f3fc",
    halo: "#0ea5e9",
    speed: 1.35,
    pulse: 0.14,
    emissiveBase: 2.0,
  },
  processing: {
    core: "#0ea5e9",
    ring: "#22d3ee",
    accent: "#93c5fd",
    halo: "#2563eb",
    speed: 1.75,
    pulse: 0.06,
    emissiveBase: 1.85,
  },
};

const FRESNEL_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPos;
  varying vec3 vObjPos;
  void main() {
    vObjPos = position;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewPos = -mvPos.xyz;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const FRESNEL_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uSecondaryColor;
  uniform float uTime;
  uniform float uAudio;
  uniform float uIntensity;
  uniform float uPower;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  varying vec3 vObjPos;

  void main() {
    vec3 normal = normalize(vNormal);
    vec3 viewDir = normalize(vViewPos);
    float fresnel = pow(1.0 - clamp(abs(dot(normal, viewDir)), 0.0, 1.0), uPower);
    float wave = 0.5 + 0.5 * sin(vObjPos.y * 7.5 - uTime * 2.8 + vObjPos.x * 3.5);
    vec3 col = mix(uColor, uSecondaryColor, wave * 0.45);
    float alpha = clamp(fresnel * uIntensity * (0.8 + uAudio * 0.65 + wave * 0.2), 0.0, 0.95);
    gl_FragColor = vec4(col, alpha);
  }
`;

function SubtleStarfield() {
  const ref = useRef<THREE.Points>(null);

  const positions = useMemo(() => {
    const count = 200;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i * 1.37;
      const radius = 5.4 + (i % 11) * 0.46;
      arr[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      arr[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
      arr[i * 3 + 2] = radius * Math.cos(phi) - 1.5;
    }
    return arr;
  }, []);

  useFrame((_, delta) => {
    if (!ref.current) return;
    ref.current.rotation.y += delta * 0.018;
    ref.current.rotation.x += delta * 0.008;
  });

  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute
          attach="attributes-position"
          count={positions.length / 3}
          array={positions}
          itemSize={3}
        />
      </bufferGeometry>
      <pointsMaterial
        size={0.026}
        color="#bae6fd"
        transparent
        opacity={0.42}
        sizeAttenuation
        blending={THREE.AdditiveBlending}
        depthWrite={false}
      />
    </points>
  );
}

function NeuralNetworkCore({ state, audioLevel }: NeuralCoreProps) {
  const groupRef = useRef<THREE.Group>(null);
  const nodesRef = useRef<THREE.Points>(null);
  const linesRef = useRef<THREE.LineSegments>(null);
  const pulsesRef = useRef<THREE.Points>(null);
  const smoothAudioRef = useRef(0);

  const network = useMemo(() => {
    const nodeCount = 34;
    const baseNodes: THREE.Vector3[] = [];
    for (let i = 0; i < nodeCount; i++) {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / nodeCount);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const radius = 0.96 + (i % 4) * 0.075;
      baseNodes.push(
        new THREE.Vector3(
          radius * Math.sin(phi) * Math.cos(theta),
          radius * Math.sin(phi) * Math.sin(theta),
          radius * Math.cos(phi)
        )
      );
    }

    const edges: Array<[number, number]> = [];
    const seen = new Set<string>();
    for (let i = 0; i < nodeCount; i++) {
      const dists: Array<{ j: number; d: number }> = [];
      for (let j = 0; j < nodeCount; j++) {
        if (i === j) continue;
        dists.push({ j, d: baseNodes[i].distanceToSquared(baseNodes[j]) });
      }
      dists.sort((a, b) => a.d - b.d);
      for (let k = 0; k < 3; k++) {
        const a = Math.min(i, dists[k].j);
        const b = Math.max(i, dists[k].j);
        const key = `${a}-${b}`;
        if (!seen.has(key)) {
          seen.add(key);
          edges.push([a, b]);
        }
      }
    }

    const nodePositions = new Float32Array(nodeCount * 3);
    const linePositions = new Float32Array(edges.length * 6);
    const pulseCount = 46;
    const pulsePositions = new Float32Array(pulseCount * 3);
    const pulseEdgeMap = new Uint16Array(pulseCount);
    const pulsePhase = new Float32Array(pulseCount);
    for (let p = 0; p < pulseCount; p++) {
      pulseEdgeMap[p] = p % edges.length;
      pulsePhase[p] = (p / pulseCount + (p % 5) * 0.13) % 1;
    }

    return {
      nodeCount,
      baseNodes,
      edges,
      nodePositions,
      linePositions,
      pulseCount,
      pulsePositions,
      pulseEdgeMap,
      pulsePhase,
    };
  }, []);

  const lineColor = useMemo(() => new THREE.Color(), []);
  const targetColor = useMemo(() => new THREE.Color(), []);

  useFrame((rootState, delta) => {
    const t = rootState.clock.elapsedTime;
    const palette = STATE_PALETTE[state];
    smoothAudioRef.current = THREE.MathUtils.lerp(
      smoothAudioRef.current,
      audioLevel,
      0.22
    );
    const amp = smoothAudioRef.current;

    if (groupRef.current) {
      const rotMult = state === "thinking" ? 1.85 : state === "processing" ? 1.45 : 1;
      groupRef.current.rotation.y += delta * 0.24 * palette.speed * rotMult;
      groupRef.current.rotation.x += delta * 0.11 * palette.speed;
    }

    const radialBase =
      state === "listening"
        ? 1 + amp * 0.16 + Math.sin(t * 3.5) * 0.025
        : state === "processing"
        ? 0.92 - Math.sin(t * 4.2) * 0.03
        : state === "speaking"
        ? 1 + amp * 0.14
        : state === "thinking"
        ? 1.03 + Math.sin(t * 5.2) * 0.035
        : 1 + Math.sin(t * 1.8) * 0.02;

    const { nodeCount, baseNodes, edges, nodePositions, linePositions } = network;
    for (let i = 0; i < nodeCount; i++) {
      const n = baseNodes[i];
      const jitter =
        state === "thinking"
          ? Math.sin(t * 5.8 + i * 1.1) * 0.045
          : state === "speaking"
          ? Math.sin(t * 7.2 + i * 0.7) * (0.02 + amp * 0.05)
          : Math.sin(t * 2.1 + i * 0.8) * 0.015;
      const scale = radialBase + jitter;
      nodePositions[i * 3] = n.x * scale;
      nodePositions[i * 3 + 1] = n.y * scale;
      nodePositions[i * 3 + 2] = n.z * scale;
    }

    for (let e = 0; e < edges.length; e++) {
      const [a, b] = edges[e];
      linePositions[e * 6] = nodePositions[a * 3];
      linePositions[e * 6 + 1] = nodePositions[a * 3 + 1];
      linePositions[e * 6 + 2] = nodePositions[a * 3 + 2];
      linePositions[e * 6 + 3] = nodePositions[b * 3];
      linePositions[e * 6 + 4] = nodePositions[b * 3 + 1];
      linePositions[e * 6 + 5] = nodePositions[b * 3 + 2];
    }

    const pulseSpeed =
      state === "thinking"
        ? 1.55
        : state === "processing"
        ? 1.35
        : state === "speaking"
        ? 1.0 + amp * 0.8
        : state === "listening"
        ? 0.85 + amp * 0.65
        : 0.42;

    const { pulseCount, pulsePositions, pulseEdgeMap, pulsePhase } = network;
    for (let p = 0; p < pulseCount; p++) {
      pulsePhase[p] = (pulsePhase[p] + delta * pulseSpeed * (0.7 + (p % 3) * 0.25)) % 1;
      const phase = pulsePhase[p];
      if (state === "processing") {
        // In processing state, pulses converge smoothly from outer nodes into the central core
        const nodeIdx = p % nodeCount;
        const inv = 1 - phase;
        pulsePositions[p * 3] = nodePositions[nodeIdx * 3] * inv;
        pulsePositions[p * 3 + 1] = nodePositions[nodeIdx * 3 + 1] * inv;
        pulsePositions[p * 3 + 2] = nodePositions[nodeIdx * 3 + 2] * inv;
      } else {
        const [a, b] = edges[pulseEdgeMap[p]];
        const ax = nodePositions[a * 3];
        const ay = nodePositions[a * 3 + 1];
        const az = nodePositions[a * 3 + 2];
        const bx = nodePositions[b * 3];
        const by = nodePositions[b * 3 + 1];
        const bz = nodePositions[b * 3 + 2];
        pulsePositions[p * 3] = ax + (bx - ax) * phase;
        pulsePositions[p * 3 + 1] = ay + (by - ay) * phase;
        pulsePositions[p * 3 + 2] = az + (bz - az) * phase;
      }
    }

    if (nodesRef.current) {
      nodesRef.current.geometry.attributes.position.needsUpdate = true;
    }
    if (linesRef.current) {
      linesRef.current.geometry.attributes.position.needsUpdate = true;
      const lMat = linesRef.current.material as THREE.LineBasicMaterial;
      targetColor.set(palette.accent);
      lineColor.lerp(targetColor, 0.12);
      lMat.color.copy(lineColor);
      lMat.opacity =
        state === "thinking"
          ? 0.56
          : state === "speaking"
          ? 0.38 + amp * 0.35
          : state === "processing"
          ? 0.46
          : state === "listening"
          ? 0.42 + amp * 0.3
          : 0.28;
    }
    if (pulsesRef.current) {
      pulsesRef.current.geometry.attributes.position.needsUpdate = true;
    }
  });

  const palette = STATE_PALETTE[state];

  return (
    <group ref={groupRef}>
      <lineSegments ref={linesRef}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            count={network.edges.length * 2}
            array={network.linePositions}
            itemSize={3}
          />
        </bufferGeometry>
        <lineBasicMaterial
          color={palette.accent}
          transparent
          opacity={0.35}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </lineSegments>

      <points ref={nodesRef}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            count={network.nodeCount}
            array={network.nodePositions}
            itemSize={3}
          />
        </bufferGeometry>
        <pointsMaterial
          size={state === "thinking" || state === "processing" ? 0.068 : 0.056}
          color={palette.core}
          transparent
          opacity={0.9}
          sizeAttenuation
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </points>

      <points ref={pulsesRef}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            count={network.pulseCount}
            array={network.pulsePositions}
            itemSize={3}
          />
        </bufferGeometry>
        <pointsMaterial
          size={0.075}
          color="#e0f2fe"
          transparent
          opacity={state === "idle" ? 0.65 : 0.95}
          sizeAttenuation
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </points>
    </group>
  );
}

function FlowingEnergyParticles({ state, audioLevel }: NeuralCoreProps) {
  const pointsRef = useRef<THREE.Points>(null);
  const smoothAudioRef = useRef(0);

  const particleData = useMemo(() => {
    const count = 300;
    const positions = new Float32Array(count * 3);
    const phi = new Float32Array(count);
    const theta = new Float32Array(count);
    const baseRadius = new Float32Array(count);
    const flowPhase = new Float32Array(count);
    const speedSeed = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      phi[i] = Math.acos(1 - (2 * (i + 0.5)) / count);
      theta[i] = Math.PI * (1 + Math.sqrt(5)) * i;
      baseRadius[i] = 1.65 + (i % 9) * 0.11;
      flowPhase[i] = (i / count + (i % 7) * 0.11) % 1;
      speedSeed[i] = 0.65 + (i % 5) * 0.18;

      const r = baseRadius[i];
      positions[i * 3] = r * Math.sin(phi[i]) * Math.cos(theta[i]);
      positions[i * 3 + 1] = r * Math.sin(phi[i]) * Math.sin(theta[i]);
      positions[i * 3 + 2] = r * Math.cos(phi[i]);
    }
    return { count, positions, phi, theta, baseRadius, flowPhase, speedSeed };
  }, []);

  useFrame((rootState, delta) => {
    if (!pointsRef.current) return;
    const t = rootState.clock.elapsedTime;
    const palette = STATE_PALETTE[state];
    smoothAudioRef.current = THREE.MathUtils.lerp(
      smoothAudioRef.current,
      audioLevel,
      0.2
    );
    const amp = smoothAudioRef.current;

    const { count, positions, phi, theta, baseRadius, flowPhase, speedSeed } =
      particleData;

    const rotRate =
      state === "thinking" ? 0.52 : state === "processing" ? 0.42 : 0.16 * palette.speed;
    pointsRef.current.rotation.y += delta * rotRate;
    pointsRef.current.rotation.x += delta * rotRate * 0.35;

    for (let i = 0; i < count; i++) {
      let r = baseRadius[i];
      const angle = theta[i] + t * 0.14 * speedSeed[i] * palette.speed;

      if (state === "processing") {
        // Particles converge continuously inward toward the core
        flowPhase[i] = (flowPhase[i] + delta * 0.48 * speedSeed[i]) % 1;
        r = 2.45 - flowPhase[i] * 1.82;
      } else if (state === "listening") {
        // Reactive expansion driven by live microphone audio
        r += amp * 0.42 + Math.sin(t * 3.6 + i * 0.4) * 0.06;
      } else if (state === "speaking") {
        // Rhythmic wave modulation synchronized to voice output
        r += amp * 0.35 + Math.sin(t * 6.0 + phi[i] * 4.0) * (0.04 + amp * 0.12);
      } else if (state === "thinking") {
        // Tight energized neural swirl
        r = baseRadius[i] * 0.94 + Math.sin(t * 4.5 + i * 0.6) * 0.11;
      } else {
        // Calm idle drift
        r += Math.sin(t * 1.5 + i * 0.5) * 0.05;
      }

      const sinPhi = Math.sin(phi[i]);
      positions[i * 3] = r * sinPhi * Math.cos(angle);
      positions[i * 3 + 1] = r * sinPhi * Math.sin(angle);
      positions[i * 3 + 2] = r * Math.cos(phi[i]);
    }

    pointsRef.current.geometry.attributes.position.needsUpdate = true;
  });

  const palette = STATE_PALETTE[state];

  return (
    <points ref={pointsRef}>
      <bufferGeometry>
        <bufferAttribute
          attach="attributes-position"
          count={particleData.count}
          array={particleData.positions}
          itemSize={3}
        />
      </bufferGeometry>
      <pointsMaterial
        size={state === "speaking" || state === "listening" ? 0.036 : 0.03}
        color={palette.accent}
        transparent
        opacity={state === "idle" ? 0.58 : 0.88}
        sizeAttenuation
        blending={THREE.AdditiveBlending}
        depthWrite={false}
      />
    </points>
  );
}

function AudioWaveformHalo({ state, audioLevel, waveformBins }: NeuralCoreProps) {
  const ringRef = useRef<THREE.LineLoop>(null);
  const smoothAudioRef = useRef(0);
  const segCount = 48;

  const { positions, lineObj } = useMemo(() => {
    const arr = new Float32Array(segCount * 3);
    for (let i = 0; i < segCount; i++) {
      const a = (i / segCount) * Math.PI * 2;
      arr[i * 3] = Math.cos(a) * 1.24;
      arr[i * 3 + 1] = Math.sin(a) * 1.24;
      arr[i * 3 + 2] = 0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
    const mat = new THREE.LineBasicMaterial({
      color: "#67e8f9",
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const loop = new THREE.LineLoop(geo, mat);
    return { positions: arr, lineObj: loop };
  }, []);

  useEffect(() => {
    return () => {
      lineObj.geometry.dispose();
      (lineObj.material as THREE.Material).dispose();
    };
  }, [lineObj]);

  useFrame((rootState, delta) => {
    const t = rootState.clock.elapsedTime;
    const palette = STATE_PALETTE[state];
    smoothAudioRef.current = THREE.MathUtils.lerp(
      smoothAudioRef.current,
      audioLevel,
      0.28
    );
    const amp = smoothAudioRef.current;

    if (ringRef.current) {
      ringRef.current.rotation.z += delta * 0.25 * palette.speed;
      ringRef.current.rotation.x = Math.sin(t * 0.55) * 0.18;
      ringRef.current.rotation.y = Math.cos(t * 0.45) * 0.16;
    }

    const bins = waveformBins && waveformBins.length > 0 ? waveformBins : null;
    const isAudioDriven = state === "speaking" || state === "listening";

    for (let i = 0; i < segCount; i++) {
      const angle = (i / segCount) * Math.PI * 2;
      let radialOffset = 0;
      let zOffset = 0;

      if (isAudioDriven && bins) {
        const binIdx = Math.floor((i / segCount) * bins.length) % bins.length;
        const nextIdx = (binIdx + 1) % bins.length;
        const binVal = (bins[binIdx] + bins[nextIdx]) * 0.5;
        radialOffset = Math.max(0, binVal - 0.1) * 0.34 + amp * 0.08;
        zOffset = Math.sin(angle * 4 + t * 5) * amp * 0.06;
      } else if (state === "thinking") {
        radialOffset = Math.sin(angle * 6 - t * 6.0) * 0.045;
      } else if (state === "processing") {
        radialOffset = -0.08 + Math.cos(angle * 3 + t * 4.5) * 0.025;
      } else {
        radialOffset = Math.sin(t * 1.9 + angle * 2) * 0.018;
      }

      const r = 1.24 + radialOffset;
      positions[i * 3] = Math.cos(angle) * r;
      positions[i * 3 + 1] = Math.sin(angle) * r;
      positions[i * 3 + 2] = zOffset;
    }

    lineObj.geometry.attributes.position.needsUpdate = true;
    const mat = lineObj.material as THREE.LineBasicMaterial;
    mat.color.set(palette.accent);
    mat.opacity = isAudioDriven ? Math.min(0.95, 0.5 + amp * 0.5) : 0.34;
  });

  return <primitive ref={ringRef} object={lineObj} />;
}

function ExpandingSoundWaves({ state, audioLevel }: NeuralCoreProps) {
  const wave0Ref = useRef<THREE.Mesh>(null);
  const wave1Ref = useRef<THREE.Mesh>(null);
  const wave2Ref = useRef<THREE.Mesh>(null);

  useFrame((rootState) => {
    const t = rootState.clock.elapsedTime;
    const waves = [wave0Ref.current, wave1Ref.current, wave2Ref.current];
    const active = state === "listening" || (state === "speaking" && audioLevel > 0.12);

    waves.forEach((mesh, idx) => {
      if (!mesh) return;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      if (!active) {
        mat.opacity = THREE.MathUtils.lerp(mat.opacity, 0, 0.12);
        mesh.scale.setScalar(1);
        return;
      }

      const speed = state === "listening" ? 0.72 : 0.9;
      const progress = (t * speed + idx / 3) % 1;
      const scale = 0.85 + progress * (1.35 + audioLevel * 0.45);
      mesh.scale.setScalar(scale);
      mesh.rotation.x = Math.sin(t * 0.5 + idx) * 0.25;
      mesh.rotation.y = Math.cos(t * 0.4 + idx) * 0.25;
      const fade = (1 - progress) * (0.48 + audioLevel * 0.42);
      mat.opacity = Math.max(0, Math.min(0.8, fade));
      mat.color.set(state === "listening" ? "#22d3ee" : "#67e8f9");
    });
  });

  return (
    <group>
      {[wave0Ref, wave1Ref, wave2Ref].map((ref, idx) => (
        <mesh key={idx} ref={ref}>
          <torusGeometry args={[1.0, 0.009, 10, 84]} />
          <meshBasicMaterial
            color="#22d3ee"
            transparent
            opacity={0}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
          />
        </mesh>
      ))}
    </group>
  );
}

function LivingNeuralHologram({ state, audioLevel, waveformBins }: NeuralCoreProps) {
  const rootRef = useRef<THREE.Group>(null);
  const coreRef = useRef<THREE.Mesh>(null);
  const coreLightRef = useRef<THREE.PointLight>(null);
  const wireframeRef = useRef<THREE.Mesh>(null);
  const ring1Ref = useRef<THREE.Mesh>(null);
  const ring2Ref = useRef<THREE.Mesh>(null);
  const ring3Ref = useRef<THREE.Mesh>(null);
  const ring4Ref = useRef<THREE.Mesh>(null);
  const satelliteGroupRef = useRef<THREE.Group>(null);

  const smoothAudioRef = useRef(0);

  const innerAuraUniforms = useMemo(
    () => ({
      uColor: { value: new THREE.Color("#00e5ff") },
      uSecondaryColor: { value: new THREE.Color("#0ea5e9") },
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uIntensity: { value: 0.95 },
      uPower: { value: 2.1 },
    }),
    []
  );

  const outerBloomUniforms = useMemo(
    () => ({
      uColor: { value: new THREE.Color("#00f0ff") },
      uSecondaryColor: { value: new THREE.Color("#0284c7") },
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uIntensity: { value: 0.65 },
      uPower: { value: 3.2 },
    }),
    []
  );

  const targetCoreColor = useMemo(() => new THREE.Color(), []);
  const targetHaloColor = useMemo(() => new THREE.Color(), []);

  useFrame((rootState, delta) => {
    const t = rootState.clock.elapsedTime;
    const palette = STATE_PALETTE[state];

    smoothAudioRef.current = THREE.MathUtils.lerp(
      smoothAudioRef.current,
      audioLevel,
      0.22
    );
    const amp = smoothAudioRef.current;

    targetCoreColor.set(palette.core);
    targetHaloColor.set(palette.halo);

    innerAuraUniforms.uTime.value = t;
    innerAuraUniforms.uAudio.value = amp;
    innerAuraUniforms.uColor.value.lerp(targetCoreColor, 0.12);
    innerAuraUniforms.uSecondaryColor.value.lerp(targetHaloColor, 0.12);
    innerAuraUniforms.uIntensity.value = THREE.MathUtils.lerp(
      innerAuraUniforms.uIntensity.value,
      state === "idle" ? 0.85 : state === "speaking" ? 1.25 + amp * 0.45 : 1.08,
      0.12
    );

    outerBloomUniforms.uTime.value = t;
    outerBloomUniforms.uAudio.value = amp;
    outerBloomUniforms.uColor.value.lerp(targetCoreColor, 0.12);
    outerBloomUniforms.uSecondaryColor.value.lerp(targetHaloColor, 0.12);
    outerBloomUniforms.uIntensity.value = THREE.MathUtils.lerp(
      outerBloomUniforms.uIntensity.value,
      state === "idle" ? 0.55 : state === "speaking" ? 0.85 + amp * 0.35 : 0.72,
      0.12
    );

    if (rootRef.current) {
      rootRef.current.position.y = Math.sin(t * 1.35) * 0.055;
    }

    if (coreLightRef.current) {
      coreLightRef.current.color.lerp(targetCoreColor, 0.12);
      coreLightRef.current.intensity =
        (state === "idle" ? 1.4 : 2.1) + amp * 1.9 + Math.sin(t * 2.5) * 0.2;
    }

    if (coreRef.current) {
      const wave =
        state === "speaking"
          ? Math.sin(t * 9.0) * 0.035 + amp * 0.24
          : state === "listening"
          ? amp * 0.2 + Math.sin(t * 3.8) * 0.025
          : state === "thinking"
          ? Math.sin(t * 6.5) * 0.065
          : state === "processing"
          ? Math.sin(t * 8.0) * 0.04 - 0.03
          : Math.sin(t * 1.8) * palette.pulse;

      const s = 1 + wave;
      coreRef.current.scale.setScalar(s);
      coreRef.current.rotation.y += delta * 0.55 * palette.speed;
      coreRef.current.rotation.z += delta * 0.22 * palette.speed;

      const mat = coreRef.current.material as THREE.MeshStandardMaterial;
      mat.color.lerp(targetCoreColor, 0.12);
      mat.emissive.lerp(targetCoreColor, 0.12);
      mat.emissiveIntensity =
        palette.emissiveBase + amp * 1.55 + Math.sin(t * 2.8) * 0.18;
    }

    if (wireframeRef.current) {
      wireframeRef.current.rotation.y -= delta * 0.5 * palette.speed;
      wireframeRef.current.rotation.x += delta * 0.32 * palette.speed;
      const ws =
        state === "processing"
          ? 1.08 + Math.sin(t * 4.5) * 0.025
          : 1.18 + amp * 0.14 + Math.cos(t * 2.2) * 0.025;
      wireframeRef.current.scale.setScalar(ws);
    }

    if (ring1Ref.current) {
      ring1Ref.current.rotation.z += delta * 0.72 * palette.speed;
      ring1Ref.current.rotation.x = Math.PI / 3 + Math.sin(t * 0.65) * 0.14;
      const r1Scale = state === "processing" ? 0.94 : 1 + amp * 0.09;
      ring1Ref.current.scale.setScalar(r1Scale);
    }

    if (ring2Ref.current) {
      ring2Ref.current.rotation.z -= delta * 0.92 * palette.speed;
      ring2Ref.current.rotation.y = Math.PI / 4 + Math.cos(t * 0.85) * 0.16;
      const r2Scale = state === "processing" ? 0.93 : 1 + amp * 0.12;
      ring2Ref.current.scale.setScalar(r2Scale);
    }

    if (ring3Ref.current) {
      ring3Ref.current.rotation.x += delta * 0.62 * palette.speed;
      ring3Ref.current.rotation.y += delta * 0.48 * palette.speed;
    }

    if (ring4Ref.current) {
      ring4Ref.current.rotation.z -= delta * 0.34 * palette.speed;
      ring4Ref.current.scale.setScalar(1 + amp * 0.14);
    }

    if (satelliteGroupRef.current) {
      satelliteGroupRef.current.rotation.z += delta * 1.1 * palette.speed;
      satelliteGroupRef.current.rotation.y = Math.PI / 4 + Math.cos(t * 0.85) * 0.16;
    }
  });

  const palette = STATE_PALETTE[state];

  return (
    <group ref={rootRef}>
      <pointLight ref={coreLightRef} position={[0, 0, 0]} intensity={1.8} distance={7} />

      {/* Central Plasma Energy Nucleus */}
      <mesh ref={coreRef}>
        <icosahedronGeometry args={[0.66, 4]} />
        <meshStandardMaterial
          color={palette.core}
          emissive={palette.core}
          emissiveIntensity={1.6}
          roughness={0.14}
          metalness={0.42}
          transparent
          opacity={0.94}
        />
      </mesh>

      {/* Inner Volumetric Fresnel Energy Mantle */}
      <mesh>
        <sphereGeometry args={[0.78, 36, 36]} />
        <shaderMaterial
          vertexShader={FRESNEL_VERTEX}
          fragmentShader={FRESNEL_FRAGMENT}
          uniforms={innerAuraUniforms}
          transparent
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* Outer Soft Volumetric Bloom Halo */}
      <mesh>
        <sphereGeometry args={[1.08, 36, 36]} />
        <shaderMaterial
          vertexShader={FRESNEL_VERTEX}
          fragmentShader={FRESNEL_FRAGMENT}
          uniforms={outerBloomUniforms}
          transparent
          side={THREE.BackSide}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* Geodesic Neural Wireframe Shell */}
      <mesh ref={wireframeRef}>
        <icosahedronGeometry args={[0.88, 1]} />
        <meshBasicMaterial
          color={palette.accent}
          wireframe
          transparent
          opacity={0.34}
        />
      </mesh>

      {/* 3D Neural Network Nodes, Synaptic Links & Flowing Pulses */}
      <NeuralNetworkCore state={state} audioLevel={audioLevel} />

      {/* Real-Time Audio-Reactive 3D Waveform Halo */}
      <AudioWaveformHalo
        state={state}
        audioLevel={audioLevel}
        waveformBins={waveformBins}
      />

      {/* Expanding Acoustic Ripples for Listening / Active Speech */}
      <ExpandingSoundWaves state={state} audioLevel={audioLevel} />

      {/* Segmented Inner Telemetry Ring */}
      <mesh ref={ring3Ref} rotation={[Math.PI / 2, 0.4, 0]}>
        <torusGeometry args={[1.1, 0.011, 12, 72, Math.PI * 1.48]} />
        <meshBasicMaterial
          color="#a5f3fc"
          transparent
          opacity={0.76}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* Transparent Gyroscope Ring 1 */}
      <mesh ref={ring1Ref} rotation={[Math.PI / 3, 0.2, 0]}>
        <torusGeometry args={[1.34, 0.018, 16, 96]} />
        <meshStandardMaterial
          color={palette.ring}
          emissive={palette.ring}
          emissiveIntensity={0.85}
          roughness={0.18}
          metalness={0.65}
          transparent
          opacity={0.72}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* Counter-Rotating Gyroscope Ring 2 + Orbital Nodes */}
      <mesh ref={ring2Ref} rotation={[-Math.PI / 3.5, Math.PI / 4, 0]}>
        <torusGeometry args={[1.58, 0.014, 16, 96]} />
        <meshBasicMaterial
          color={palette.core}
          transparent
          opacity={0.65}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      <group ref={satelliteGroupRef} rotation={[-Math.PI / 3.5, Math.PI / 4, 0]}>
        <mesh position={[1.58, 0, 0]}>
          <sphereGeometry args={[0.042, 12, 12]} />
          <meshBasicMaterial color="#e0f2fe" />
        </mesh>
        <mesh position={[-1.58, 0, 0]}>
          <sphereGeometry args={[0.036, 12, 12]} />
          <meshBasicMaterial color={palette.accent} />
        </mesh>
      </group>

      {/* Outer Segmented Equator HUD Ring */}
      <mesh ref={ring4Ref} rotation={[Math.PI / 2.2, -0.15, 0]}>
        <torusGeometry args={[1.86, 0.009, 12, 120, Math.PI * 1.72]} />
        <meshBasicMaterial
          color={palette.accent}
          transparent
          opacity={0.44}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      {/* State-Driven Flowing Energy Particles */}
      <FlowingEnergyParticles state={state} audioLevel={audioLevel} />

      {/* Subtle Spatial Sparkles */}
      <Sparkles
        count={42}
        scale={4.3}
        size={state === "speaking" ? 2.4 : 1.7}
        speed={state === "thinking" || state === "processing" ? 1.45 : 0.55}
        color={palette.core}
        opacity={0.58}
      />
    </group>
  );
}

class CanvasErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full items-center justify-center">
          <div className="h-32 w-32 rounded-full border-2 border-cyan-400/60 bg-cyan-500/15 shadow-neon-cyan animate-pulse" />
        </div>
      );
    }
    return this.props.children;
  }
}

export interface JarvisOrbProps {
  state: AssistantState;
  audioLevel: number;
  waveformBins?: number[];
  className?: string;
}

export const JarvisOrb = React.memo(function JarvisOrb({
  state,
  audioLevel,
  waveformBins,
  className,
}: JarvisOrbProps) {
  return (
    <div className={className}>
      <CanvasErrorBoundary>
        <Canvas
          camera={{ position: [0, 0, 5.35], fov: 44 }}
          gl={{
            antialias: true,
            alpha: true,
            powerPreference: "high-performance",
          }}
          dpr={[1, 1.5]}
        >
          <ambientLight intensity={0.4} />
          <pointLight position={[4, 4, 5]} intensity={1.7} color="#00f0ff" />
          <pointLight position={[-4, -3, -2]} intensity={1.25} color="#0ea5e9" />
          <pointLight position={[0, 4, -4]} intensity={0.9} color="#6366f1" />
          <SubtleStarfield />
          <LivingNeuralHologram
            state={state}
            audioLevel={audioLevel}
            waveformBins={waveformBins}
          />
        </Canvas>
      </CanvasErrorBoundary>
    </div>
  );
});
