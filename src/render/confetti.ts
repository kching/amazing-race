/**
 * Self-contained continuous confetti fountain for the render layer. No React
 * imports (invariant #1) — the scene owns it imperatively and disposes
 * geometries/materials explicitly (invariant #5).
 *
 * Physics is intentionally cheap: ballistic arcs with mild horizontal
 * damping, a fixed particle pool recycled through per-particle lifetimes,
 * and no allocations inside `update()` (call it once per rendered frame).
 */

import * as THREE from "three";

const PARTICLE_COUNT = 320;
/** Particles spawned per second while `emitting` is true. */
const SPAWN_RATE = 260;
const LIFETIME_MIN = 1.3;
const LIFETIME_MAX = 2.3;
// Tuned for the tiny track scale: snappy pops, quick fall-off.
const GRAVITY = 5.5; // world units/s^2
const BURST_SPEED_MIN = 1.4;
const BURST_SPEED_MAX = 3.2;
const UPWARD_BIAS = 1.6;
const HORIZONTAL_DAMPING = 1.1; // exponential decay rate, 1/s
const POINT_SIZE = 0.14;
/** Park dead particles far below the ground plane, out of sight. */
const PARK_Y = -10;

const CONFETTI_PALETTE = [
  0xffd166, 0xef476f, 0x06d6a0, 0x118ab2, 0xf78c6f, 0x9b5de5, 0xf15bb5,
] as const;

/**
 * A confetti fountain anchored at a world-space origin. While `emitting`,
 * it continuously respawns particles; set `emitting = false` to let the
 * remaining particles fall away, after which `done` flips true. Then call
 * `dispose()` and detach `object`.
 */
export class ConfettiFountain {
  /** Points mesh added to the Three.js scene by the owner. */
  readonly object: THREE.Points;
  /** When false, no new particles spawn (existing ones keep falling). */
  emitting = true;
  /** True once emission has stopped and every particle has expired. */
  done = false;

  private readonly origin = new THREE.Vector3();
  private readonly positions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly ages: Float32Array;
  private readonly lifetimes: Float32Array;
  private readonly baseColors: Float32Array;
  private readonly colors: Float32Array;
  private readonly positionAttribute: THREE.BufferAttribute;
  private readonly colorAttribute: THREE.BufferAttribute;
  private readonly material: THREE.PointsMaterial;
  private readonly geometry: THREE.BufferGeometry;
  private spawnCredit = 0;

  constructor(origin: THREE.Vector3) {
    this.origin.copy(origin);
    this.positions = new Float32Array(PARTICLE_COUNT * 3);
    this.velocities = new Float32Array(PARTICLE_COUNT * 3);
    this.baseColors = new Float32Array(PARTICLE_COUNT * 3);
    this.colors = new Float32Array(PARTICLE_COUNT * 3);
    this.ages = new Float32Array(PARTICLE_COUNT);
    this.lifetimes = new Float32Array(PARTICLE_COUNT);

    const color = new THREE.Color();
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const offset = i * 3;
      this.positions[offset + 1] = PARK_Y;
      // Start expired so every particle waits for its first spawn tick.
      this.ages[i] = Infinity;
      this.lifetimes[i] = 1;
      const hex = CONFETTI_PALETTE[i % CONFETTI_PALETTE.length] ?? 0xffd166;
      color.setHex(hex);
      this.baseColors[offset] = color.r;
      this.baseColors[offset + 1] = color.g;
      this.baseColors[offset + 2] = color.b;
    }

    this.positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    this.colorAttribute = new THREE.BufferAttribute(this.colors, 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", this.positionAttribute);
    this.geometry.setAttribute("color", this.colorAttribute);
    this.material = new THREE.PointsMaterial({
      size: POINT_SIZE,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      // Ignore fog so the confetti stays vivid regardless of camera distance.
      fog: false,
    });
    this.object = new THREE.Points(this.geometry, this.material);
    this.object.frustumCulled = false;
  }

  /**
   * Advances the simulation: respawns particles while emitting, applies
   * ballistic motion, fades colors near each particle's end of life, and
   * flips `done` once emission has stopped and nothing remains airborne.
   */
  update(deltaSeconds: number): void {
    if (this.done) return;

    this.spawnCredit += SPAWN_RATE * deltaSeconds;
    const damp = Math.exp(-HORIZONTAL_DAMPING * deltaSeconds);
    let alive = 0;

    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const offset = i * 3;
      const age = (this.ages[i] ?? Infinity) + deltaSeconds;

      const expired = age >= (this.lifetimes[i] ?? 0);
      if (expired) {
        if (this.emitting && this.spawnCredit >= 1) {
          // Respawn this slot as a fresh particle.
          this.spawnCredit -= 1;
          this.ages[i] = 0;
          this.lifetimes[i] =
            LIFETIME_MIN + Math.random() * (LIFETIME_MAX - LIFETIME_MIN);
          const theta = Math.random() * Math.PI * 2;
          const cosPhi = Math.random() * 2 - 1;
          const sinPhi = Math.sqrt(Math.max(1 - cosPhi * cosPhi, 0));
          const speed =
            BURST_SPEED_MIN +
            Math.random() * (BURST_SPEED_MAX - BURST_SPEED_MIN);
          this.velocities[offset] = Math.cos(theta) * sinPhi * speed;
          this.velocities[offset + 1] =
            Math.abs(cosPhi) * speed * 0.7 + UPWARD_BIAS * (0.5 + Math.random());
          this.velocities[offset + 2] = Math.sin(theta) * sinPhi * speed;
          this.positions[offset] = this.origin.x;
          this.positions[offset + 1] = this.origin.y;
          this.positions[offset + 2] = this.origin.z;
          this.colors[offset] = this.baseColors[offset] ?? 1;
          this.colors[offset + 1] = this.baseColors[offset + 1] ?? 1;
          this.colors[offset + 2] = this.baseColors[offset + 2] ?? 1;
          alive += 1;
          continue;
        }
        // Dead: park it out of sight and keep it black until recycled.
        this.ages[i] = age;
        this.positions[offset] = this.origin.x;
        this.positions[offset + 1] = PARK_Y;
        this.positions[offset + 2] = this.origin.z;
        this.colors[offset] = 0;
        this.colors[offset + 1] = 0;
        this.colors[offset + 2] = 0;
        continue;
      }

      this.ages[i] = age;
      alive += 1;
      const dampedX = (this.velocities[offset] ?? 0) * damp;
      const dampedY = (this.velocities[offset + 1] ?? 0) - GRAVITY * deltaSeconds;
      const dampedZ = (this.velocities[offset + 2] ?? 0) * damp;
      const px = this.positions[offset] ?? 0;
      const py = this.positions[offset + 1] ?? 0;
      const pz = this.positions[offset + 2] ?? 0;
      this.velocities[offset] = dampedX;
      this.velocities[offset + 1] = dampedY;
      this.velocities[offset + 2] = dampedZ;
      this.positions[offset] = px + dampedX * deltaSeconds;
      this.positions[offset + 1] = py + dampedY * deltaSeconds;
      this.positions[offset + 2] = pz + dampedZ * deltaSeconds;

      // Fade toward black over the last third of each particle's life so
      // deaths are invisible against the sky.
      const lifeT = age / (this.lifetimes[i] ?? 1);
      const fade = lifeT < 0.7 ? 1 : 1 - (lifeT - 0.7) / 0.3;
      this.colors[offset] = (this.baseColors[offset] ?? 0) * fade;
      this.colors[offset + 1] = (this.baseColors[offset + 1] ?? 0) * fade;
      this.colors[offset + 2] = (this.baseColors[offset + 2] ?? 0) * fade;
    }

    this.positionAttribute.needsUpdate = true;
    this.colorAttribute.needsUpdate = true;

    if (!this.emitting && alive === 0) this.done = true;
  }

  /** Frees GPU resources. The owner must detach `object` from the scene. */
  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}