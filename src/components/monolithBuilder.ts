import { getTrackItems, normalizeStepNotes, parseStepNote } from '../types';
import type { TrackState, SoundState, SoundGroupState } from '../types';

export interface MonolithBlock {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  /** Subtle tonal tint offset (-1..1) so adjacent interlocking slabs read with crisp depth */
  shadeBias: number;
}

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number) {
  let s = (seed || 0x9e3779b9) >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getSoundStats(sound: SoundState) {
  let activeSteps = 0;
  let totalNotes = 0;
  let octaveSum = 0;
  let octaveCount = 0;

  const configs = sound.stepConfigs || [];
  const ratios = sound.stepRatios || [];

  for (let i = 0; i < configs.length; i++) {
    const ratio = ratios[i];
    const enabled = ratio !== null && ratio !== undefined && ratio !== '' && ratio !== 0;
    if (!enabled && i > 0) continue;
    const notes = normalizeStepNotes(configs[i]);
    if (notes.length > 0) {
      activeSteps++;
      totalNotes += notes.length;
      for (const n of notes) {
        octaveSum += parseStepNote(n, configs[i]?.octave ?? 3).octave;
        octaveCount++;
      }
    }
  }

  const avgOctave = octaveCount > 0 ? octaveSum / octaveCount : (sound.octave ?? 3);
  const vol = clamp(sound.volume ?? 0.6, 0.1, 1);
  const fxWeight =
    (sound.reverbAmount ?? 0) * 0.4 +
    (sound.delayAmount ?? 0) * 0.6 +
    (sound.granulatorAmount ?? 0) * 0.7 +
    (sound.chorusAmount ?? 0) * 0.3 +
    (sound.distortionAmount ?? 0) * 0.5;

  return {
    activeSteps: Math.max(1, activeSteps),
    totalNotes,
    avgOctave,
    vol,
    fxWeight,
  };
}

function buildSoundBlocks(
  sound: SoundState,
  anchorX: number,
  anchorY: number,
  anchorZ: number,
  dirX: number,
  dirZ: number,
  scale: number,
  rand: () => number,
  out: MonolithBlock[]
) {
  const { activeSteps, totalNotes, avgOctave, vol, fxWeight } = getSoundStats(sound);
  const octaveNorm = clamp((avgOctave - 1) / 5, 0, 1); // 0 = sub bass, 1 = high shimmer
  const sizeBoost = 0.7 + vol * 0.65;

  // Source type determines the architectural archetype
  const isNoise = sound.sourceType === 'noise';
  const isPercussive =
    sound.sourceType === 'metal' ||
    sound.sourceType === 'gong' ||
    sound.sourceType === 'pluck' ||
    sound.sourceType === 'kick';

  let w: number;
  let h: number;
  let d: number;

  if (isNoise) {
    // Sweeping horizontal brutalist slabs and long cantilevered walls
    const flip = rand() > 0.5;
    w = (flip ? 1.55 : 0.34) * sizeBoost * scale;
    d = (flip ? 0.36 : 1.55) * sizeBoost * scale;
    h = (0.55 + (1 - octaveNorm) * 0.55) * sizeBoost * scale;
  } else if (isPercussive) {
    // Slender vertical monolith towers
    w = (0.28 + rand() * 0.24) * sizeBoost * scale;
    d = (0.28 + rand() * 0.24) * sizeBoost * scale;
    h = (0.95 + octaveNorm * 0.95 + rand() * 0.35) * sizeBoost * scale;
  } else {
    // Synth / FM / AM / Duo: solid stepped architectural cuboids
    w = (0.58 + (1 - octaveNorm) * 0.55 + rand() * 0.35) * sizeBoost * scale;
    d = (0.58 + (1 - octaveNorm) * 0.45 + rand() * 0.35) * sizeBoost * scale;
    h = (0.62 + octaveNorm * 0.75 + rand() * 0.35) * sizeBoost * scale;
  }

  // Lower-octave sounds ground lower; higher-octave sounds sit higher
  const yOffset = (octaveNorm - 0.45) * 0.65 * scale;
  const px = anchorX + (rand() - 0.5) * 0.32 * scale;
  const py = anchorY + yOffset;
  const pz = anchorZ + (rand() - 0.5) * 0.32 * scale;

  out.push({
    x: px,
    y: py,
    z: pz,
    w,
    h,
    d,
    shadeBias: (rand() - 0.5) * 0.4,
  });

  // Step complexity adds stepped upper ledges / cantilevered sub-blocks
  const subBlockCount = clamp(
    Math.floor((activeSteps - 1) * 0.45 + (totalNotes > 4 ? 1 : 0)),
    0,
    3
  );
  for (let i = 0; i < subBlockCount; i++) {
    const sw = w * (0.35 + rand() * 0.45);
    const sd = d * (0.35 + rand() * 0.45);
    const sh = h * (0.28 + rand() * 0.42);
    const sx = px + (rand() - 0.5) * (w * 0.75);
    const sz = pz + (rand() - 0.5) * (d * 0.75);
    const sy = py + (rand() > 0.35 ? h * 0.42 : -h * 0.32);

    out.push({
      x: sx,
      y: sy,
      z: sz,
      w: Math.max(0.16, sw),
      h: Math.max(0.18, sh),
      d: Math.max(0.16, sd),
      shadeBias: (rand() - 0.5) * 0.5,
    });
  }

  // Delay / granulator / distortion spawns detached outer echo pillars & thin fins
  if ((sound.delayAmount ?? 0) > 0.15 || (sound.granulatorAmount ?? 0) > 0.15 || fxWeight > 0.55) {
    const echoCount = fxWeight > 1.0 ? 2 : 1;
    for (let e = 0; e < echoCount; e++) {
      const dist = (0.75 + e * 0.52 + rand() * 0.35) * scale;
      const lateral = (rand() - 0.5) * 0.65 * scale;
      const ex = px + dirX * dist - dirZ * lateral;
      const ez = pz + dirZ * dist + dirX * lateral;
      const ey = py - (0.18 + e * 0.18) * scale;
      const ew = (0.2 + rand() * 0.22) * scale;
      const ed = (0.2 + rand() * 0.22) * scale;
      const eh = (0.55 + rand() * 0.85) * scale;

      out.push({
        x: ex,
        y: ey,
        z: ez,
        w: ew,
        h: eh,
        d: ed,
        shadeBias: (rand() - 0.5) * 0.35,
      });
    }
  }

  // High distortion or LFO modulation adds a sharp cantilevered architectural fin
  if ((sound.distortionAmount ?? 0) > 0.2 || (sound.volLfoDepth ?? 0) > 0.45) {
    const finHorizontal = rand() > 0.5;
    out.push({
      x: px + dirX * (w * 0.55),
      y: py + (rand() - 0.5) * h * 0.4,
      z: pz + dirZ * (d * 0.55),
      w: finHorizontal ? (0.95 + rand() * 0.6) * scale : 0.16 * scale,
      h: (0.45 + rand() * 0.65) * scale,
      d: finHorizontal ? 0.16 * scale : (0.95 + rand() * 0.6) * scale,
      shadeBias: (rand() - 0.5) * 0.45,
    });
  }
}

function buildGroupWing(
  group: SoundGroupState,
  sounds: SoundState[],
  wingAngle: number,
  wingRadius: number,
  rand: () => number,
  out: MonolithBlock[]
) {
  const activeSounds = sounds.filter((s) => !s.isMuted);
  if (activeSounds.length === 0) return;

  const dirX = Math.cos(wingAngle);
  const dirZ = Math.sin(wingAngle);
  const perpX = -dirZ;
  const perpZ = dirX;

  const cx = dirX * wingRadius;
  const cz = dirZ * wingRadius;
  const cy = (rand() - 0.5) * 0.35;

  // Group podium / unifying brutalist terrace
  const podiumSpan = clamp(0.85 + activeSounds.length * 0.26, 1.0, 2.2);
  const podiumDepth = clamp(0.75 + activeSounds.length * 0.16, 0.85, 1.55);
  const alignX = Math.abs(dirX) >= Math.abs(dirZ);

  out.push({
    x: cx,
    y: cy - 0.25,
    z: cz,
    w: alignX ? podiumDepth : podiumSpan,
    h: 0.48 + rand() * 0.28,
    d: alignX ? podiumSpan : podiumDepth,
    shadeBias: -0.1 + (rand() - 0.5) * 0.2,
  });

  // Arrange nested sounds within the group according to group playMode
  const playMode = group.playMode ?? 'all';
  const count = activeSounds.length;
  const soundScale = count > 4 ? 0.72 : count > 2 ? 0.82 : 0.92;

  for (let i = 0; i < count; i++) {
    const s = activeSounds[i];
    const t = count === 1 ? 0 : (i / (count - 1)) * 2 - 1; // -1..1

    let sx: number;
    let sy: number;
    let sz: number;

    if (playMode === 'sequence') {
      // Stepped colonnade along the wing axis
      sx = cx + perpX * (t * podiumSpan * 0.42) + dirX * (i * 0.12);
      sz = cz + perpZ * (t * podiumSpan * 0.42) + dirZ * (i * 0.12);
      sy = cy + 0.1 + t * 0.22;
    } else if (playMode === 'random') {
      // Asymmetric cantilevered cluster
      const radial = 0.25 + rand() * 0.55;
      const spread = (rand() - 0.5) * podiumSpan * 0.85;
      sx = cx + dirX * radial + perpX * spread;
      sz = cz + dirZ * radial + perpZ * spread;
      sy = cy + (rand() - 0.3) * 0.55;
    } else {
      // 'all': dense interlocking architectural mass
      const localAngle = wingAngle + (i / Math.max(1, count)) * Math.PI * 1.4 - 0.7;
      const localR = 0.28 + (i % 2) * 0.34;
      sx = cx + Math.cos(localAngle) * localR;
      sz = cz + Math.sin(localAngle) * localR;
      sy = cy + 0.08 + (rand() - 0.5) * 0.35;
    }

    buildSoundBlocks(s, sx, sy, sz, dirX, dirZ, soundScale, rand, out);
  }
}

/**
 * Generates a deterministic 3D brutalist monolith cluster from a Doom Loop track's
 * nested groups, sounds, and synthesis/effect properties.
 */
export function buildTrackMonoliths(track: TrackState | null | undefined): MonolithBlock[] {
  const seedStr = track
    ? `${track.id}:${track.name}:${track.sounds.length}:${track.soundGroups?.length ?? 0}`
    : 'doom-loop-default';
  const rand = createRng(hashString(seedStr));
  const blocks: MonolithBlock[] = [];

  if (!track || track.sounds.length === 0) {
    // Minimal fallback monolith if no track is loaded
    blocks.push(
      { x: 0, y: 0, z: 0, w: 2.0, h: 0.9, d: 1.8, shadeBias: 0 },
      { x: -1.2, y: -0.1, z: 0.4, w: 0.7, h: 1.1, d: 1.2, shadeBias: -0.15 },
      { x: 1.3, y: -0.2, z: 0.5, w: 0.3, h: 1.3, d: 1.8, shadeBias: 0.1 }
    );
    return blocks;
  }

  const items = getTrackItems(track.sounds, track.soundGroups ?? []);
  const activeItems = items.filter((item) => {
    if (item.type === 'sound') return !item.sound.isMuted;
    return !item.group.isMuted && item.sounds.some((s) => !s.isMuted);
  });

  const effectiveItems = activeItems.length > 0 ? activeItems : items;
  const totalActiveSounds = effectiveItems.reduce(
    (sum, it) => sum + (it.type === 'sound' ? 1 : it.sounds.filter((s) => !s.isMuted).length || 1),
    0
  );

  // 1. Central Track Plinth — scaled by global track reverb, fog, and sound count
  const reverbFactor = clamp((track.reverbDecay ?? 4) / 15, 0, 1);
  const fogFactor = clamp(track.fog ?? 0, 0, 1);
  const complexity = clamp(totalActiveSounds / 10, 0.15, 1);

  const coreW = 1.45 + reverbFactor * 0.65 + complexity * 0.45;
  const coreD = 1.35 + fogFactor * 0.55 + complexity * 0.45;
  const coreH = 0.68 + complexity * 0.42;

  blocks.push({
    x: 0,
    y: -0.12,
    z: 0,
    w: coreW,
    h: coreH,
    d: coreD,
    shadeBias: 0.05,
  });

  // Optional secondary stepped terrace on the central plinth for lush tracks
  if (totalActiveSounds >= 3 || (track.fripp ?? 0) > 0.2) {
    blocks.push({
      x: (rand() - 0.5) * 0.45,
      y: coreH * 0.45,
      z: (rand() - 0.5) * 0.45,
      w: coreW * (0.45 + rand() * 0.25),
      h: 0.35 + rand() * 0.35,
      d: coreD * (0.45 + rand() * 0.25),
      shadeBias: 0.15,
    });
  }

  // 2. Place each top-level group wing or standalone sound around the central plinth
  const baseAngle = rand() * Math.PI * 2;
  const itemCount = effectiveItems.length;

  for (let i = 0; i < itemCount; i++) {
    const item = effectiveItems[i];
    const angle = baseAngle + (i / Math.max(1, itemCount)) * Math.PI * 2 + (rand() - 0.5) * 0.38;
    const radius = 0.85 + Math.min(0.65, itemCount * 0.08) + rand() * 0.35;

    if (item.type === 'group') {
      buildGroupWing(item.group, item.sounds, angle, radius, rand, blocks);
    } else {
      const dirX = Math.cos(angle);
      const dirZ = Math.sin(angle);
      const soundScale = itemCount > 6 ? 0.78 : 0.94;
      buildSoundBlocks(
        item.sound,
        dirX * radius,
        (rand() - 0.5) * 0.25,
        dirZ * radius,
        dirX,
        dirZ,
        soundScale,
        rand,
        blocks
      );
    }
  }

  // 3. Global granulator / fripp / drift adds detached floating monoliths on the outer perimeter
  const outerCount =
    ((track.fripp ?? 0) > 0.15 ? 2 : 0) +
    ((track.granulatorDensity ?? 0) > 0.55 ? 2 : 0) +
    ((track.drift ?? 0) > 0.25 ? 1 : 0);

  for (let i = 0; i < outerCount; i++) {
    const a = baseAngle + i * 2.1 + rand() * 0.8;
    const r = 1.9 + rand() * 0.75;
    blocks.push({
      x: Math.cos(a) * r,
      y: -0.35 + (rand() - 0.5) * 0.6,
      z: Math.sin(a) * r,
      w: 0.24 + rand() * 0.34,
      h: 0.75 + rand() * 0.95,
      d: 0.24 + rand() * 0.34,
      shadeBias: (rand() - 0.5) * 0.3,
    });
  }

  // 4. Normalize bounding radius so every track fits the frame cleanly regardless of complexity
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (const b of blocks) {
    minX = Math.min(minX, b.x - b.w * 0.5);
    maxX = Math.max(maxX, b.x + b.w * 0.5);
    minY = Math.min(minY, b.y - b.h * 0.5);
    maxY = Math.max(maxY, b.y + b.h * 0.5);
    minZ = Math.min(minZ, b.z - b.d * 0.5);
    maxZ = Math.max(maxZ, b.z + b.d * 0.5);
  }

  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const maxSpan = Math.max(spanX, spanY * 1.15, spanZ, 2.2);
  const targetSpan = 4.5;
  const normScale = targetSpan / maxSpan;

  for (const b of blocks) {
    b.x = (b.x - centerX) * normScale;
    b.y = (b.y - centerY) * normScale;
    b.z = (b.z - centerZ) * normScale;
    b.w *= normScale;
    b.h *= normScale;
    b.d *= normScale;
  }

  return blocks;
}
