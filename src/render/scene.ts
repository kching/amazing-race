/**
 * Imperative Three.js scene for the tortoise race. No React state
 * subscriptions inside the requestAnimationFrame loop (invariant #4):
 * the UI pushes snapshots via `syncState`, and the loop only interpolates
 * mesh positions between ticks.
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import tortoiseModelUrl from "../assets/tortoise.glb";
import { ConfettiFountain } from "./confetti";
import type { RaceState } from "../sim/engine";
import type { Participant } from "../sim/engine";

// Comically short track visuals are tiny; keep constants module-level.
const FOG_NEAR = 70;
const FOG_FAR = 240;
// Ground deliberately oversized so its edges always sit well beyond the fog
// far plane (with maxDistance 120 the camera can never get close enough to
// see an edge before fog swallows it).
const GROUND_SIZE = 2000;

export const TORTOISE_PALETTE = [
  0xe74c3c, 0x3498db, 0x2ecc71, 0xf1c40f, 0x9b59b6, 0xe67e22, 0x1abc9c,
  0xfd79a8,
] as const;

// Winner celebration window: confetti streams while the camera sweeps a
// full half-circle around the winner tortoise, dollying in close before
// control returns to the player.
const CELEBRATION_SECONDS = 6;
const CELEBRATION_ORBIT_SPEED = 2 * Math.PI / CELEBRATION_SECONDS; // rad/s -> 180°
// Closest comfortable vantage for a single tortoise (~0.5 units wide).
const CELEBRATION_ZOOM_RADIUS = 3.2;
// Eased duration of the celebration dolly-in toward that radius.
const CELEBRATION_ZOOM_SECONDS = 1.8;
// Eased duration for the orbit pivot to glide onto the winner so retargeting
// never snaps the view.
const CELEBRATION_PIVOT_SECONDS = 1.2;
// Duration of the eased camera re-frame when a fresh race starts or the
// roster changes; user input cancels it immediately. Exported so the race
// controller can defer starting until the glide finishes.
export const CAMERA_RESET_TWEEN_SECONDS = 6;

/** Soft S-curve shared by every camera tween: no abrupt start or stop. */
const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

export interface TortoiseViewOptions {
  container: HTMLElement;
  trackLength: number;
}

// Tuned for the comically short 4 m track: snug lanes and smallish racers.
const LANE_WIDTH = 1.6;
const TORTOISE_SIZE = 0.5;
const TORTOISE_HEIGHT = 0.35;
// Scale factor for the loaded Blender tortoise so it fits inside one lane.
const MODEL_SCALE = 0.45;
// Name of the Blender object holding the carapace; only this mesh gets the
// per-racer palette tint. The body keeps its authored texture material.
const SHELL_MESH_NAME = "shell";

interface TortoiseVisual {
  mesh: THREE.Object3D;
  /** Resting y for the root (models sit on the ground; cubes float at half height). */
  baseY: number;
  /** Billboard name tag hovering above the tortoise. */
  label: THREE.Sprite;
  /** Name currently baked into the label texture (for change detection). */
  labelName: string;
  /** Distance rendered last frame (interpolation source). */
  renderedDistance: number;
  /** Target distance from the latest simulation snapshot. */
  targetDistance: number;
}

/** World-space height of the name tag above each tortoise's root. */
const LABEL_HEIGHT = 1.2;
// Screen-constant sizing: at this camera distance the label renders at its
// base world scale; farther away it scales up proportionally so the text
// stays the same apparent size at any orbit angle or zoom level.
const LABEL_REF_DISTANCE = 20;

/** Builds a camera-facing sprite with the tortoise's name drawn on a canvas. */
const createNameSprite = (name: string): THREE.Sprite => {
  const font = "bold 110px system-ui, sans-serif";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    // Fallback: empty sprite keeps positioning consistent.
    return new THREE.Sprite(new THREE.SpriteMaterial());
  }
  ctx.font = font;
  const padding = 40;
  canvas.width = Math.ceil(ctx.measureText(name).width) + padding * 2;
  canvas.height = 160;
  // Resizing the canvas resets context state, so re-apply.
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 18;
  ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
  ctx.fillStyle = "#ffffff";
  ctx.strokeText(name, canvas.width / 2, canvas.height / 2);
  ctx.fillText(name, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  const worldHeight = 0.8;
  const worldWidth = (canvas.width / canvas.height) * worldHeight;
  sprite.scale.set(worldWidth, worldHeight, 1);
  // Remember the reference scale so frame() can rescale by camera distance.
  sprite.userData.baseScale = { width: worldWidth, height: worldHeight };
  return sprite;
};

export class TortoiseRaceScene {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private tortoises = new Map<string, TortoiseVisual>();
  private disposables: Array<{ dispose(): void }> = [];
  private rafId: number | null = null;
  private disposed = false;
  private resizeObserver: ResizeObserver;
  private state: RaceState | null = null;
  private modelTemplate: THREE.Object3D | null = null;
  private modelBBox = new THREE.Box3();
  private trackLengthValue: number;
  private scratch = new THREE.Vector3();
  private scratchOffset = new THREE.Vector3();
  private scratchSpherical = new THREE.Spherical();
  private pressedKeys = new Set<string>();
  private lastFrameTime = performance.now();
  /** Active winner-celebration fountain (at most one at a time). */
  private confetti: ConfettiFountain | null = null;
  /** Winner id already celebrated, so repeated syncs don't re-trigger. */
  private celebratedWinnerId: string | null = null;
  /** performance.now() timestamp until which the celebration sweep runs. */
  private celebrationEndsAt = 0;
  /** Camera distance the celebration dolly eases toward. */
  private celebrationZoomRadius = 0;
  /** Dolly endpoints + clocks (no per-frame allocation). */
  private celebrationZoomStartRadius = 0;
  private celebrationZoomElapsed = 0;
  private readonly celebrationPivotFrom = new THREE.Vector3();
  private readonly celebrationPivotTo = new THREE.Vector3();
  private celebrationPivotElapsed = 0;
  /** Eased track re-frame (camera position + orbit target), no allocations. */
  private cameraTweenActive = false;
  private tweenElapsed = 0;
  private readonly tweenFromPosition = new THREE.Vector3();
  private readonly tweenToPosition = new THREE.Vector3();
  private readonly tweenFromTarget = new THREE.Vector3();
  private readonly tweenToTarget = new THREE.Vector3();
  private handleKeyDown = (event: KeyboardEvent): void => this.setKey(event, true);
  private handleKeyUp = (event: KeyboardEvent): void => this.setKey(event, false);
  private handleBlur = (): void => this.pressedKeys.clear();
  /** Any manual orbit/zoom interaction cancels an in-flight camera tween. */
  private handleCameraInteraction = (): void => {
    this.cameraTweenActive = false;
  };

  constructor(options: TortoiseViewOptions) {
    const { container, trackLength } = options;
    this.trackLengthValue = trackLength;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x87ceeb);
    // Fog band hides everything past FAR_HIDE, including the ground tile's
    // far edge, so no seam ever shows against the sky.
    this.scene.fog = new THREE.Fog(0x87ceeb, FOG_NEAR, FOG_FAR);

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.05;
    // Pure orbital rig: drag rotates around the target, wheel zooms.
    // No panning — the pivot stays on the track so the camera always orbits it.
    this.controls.enablePan = false;
    this.controls.minDistance = 0;
    this.controls.maxDistance = 120;

    this.buildEnvironment();
    void this.loadTortoiseModel();

    this.resizeObserver = new ResizeObserver(() => this.handleResize(container));
    this.resizeObserver.observe(container);
    // Size the canvas before framing so the camera sees the real aspect.
    this.handleResize(container);
    this.resetCamera();

    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("blur", this.handleBlur);
    this.controls.addEventListener("start", this.handleCameraInteraction);

    const loop = (): void => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(loop);
      this.frame();
    };
    this.rafId = requestAnimationFrame(loop);
  }

  /** Push the latest race snapshot; meshes interpolate toward targets next frames. */
  syncState(state: RaceState): void {
    // A new race begins either by falling back to setup ("New race" /
    // reset) or by restarting straight from finished (the panel's
    // "Race again" button calls start() without a reset): re-frame in both
    // cases so the zoomed-in winner close-up never carries over.
    const startingFreshRace =
      this.state !== null &&
      ((this.state.phase !== "setup" && state.phase === "setup") ||
        (this.state.phase === "finished" && state.phase === "running"));
    // Adding/removing racers re-lays the lanes too, so re-frame the track
    // whenever the participant id set changes (renames keep ids stable).
    const previousRoster = this.state?.participants;
    let rosterChanged = false;
    if (previousRoster && previousRoster.length !== state.participants.length) {
      rosterChanged = true;
    } else if (previousRoster) {
      for (let i = 0; i < state.participants.length; i += 1) {
        if (state.participants[i]?.id !== previousRoster[i]?.id) {
          rosterChanged = true;
          break;
        }
      }
    }
    if (startingFreshRace || rosterChanged) this.beginCameraReset();
    this.state = state;
    this.ensureTortoiseMeshes(state.participants);
    for (const participant of state.participants) {
      const visual = this.tortoises.get(participant.id);
      if (!visual) continue;
      visual.targetDistance = state.distances.get(participant.id) ?? 0;
    }
    this.updateCelebration(state);
  }

  /**
   * Fires the winner celebration: a confetti fountain above the winner plus
   * a slow camera sweep around it, both running for CELEBRATION_SECONDS.
   * Cleared on reset/rebuild.
   */
  private updateCelebration(state: RaceState): void {
    if (state.phase === "finished" && state.winnerId) {
      if (this.celebratedWinnerId === state.winnerId) return;
      this.celebratedWinnerId = state.winnerId;
      const visual = this.tortoises.get(state.winnerId);
      const distance =
        visual?.targetDistance ?? this.state?.distances.get(state.winnerId) ?? 0;
      const z = visual?.mesh.position.z ?? 0;
      const x = this.distanceToX(Math.min(distance, this.trackLengthValue));
      // Glide the orbit pivot onto the winner instead of snapping the view.
      this.celebrationPivotFrom.copy(this.controls.target);
      this.celebrationPivotTo.set(x, TORTOISE_HEIGHT / 2, z);
      this.celebrationPivotElapsed = 0;
      // Drop any straggler from an earlier win, then start fresh emission.
      // The celebration owns the camera now; abandon any pending re-frame.
      this.cameraTweenActive = false;
      this.clearConfetti();
      this.scratch.set(x, TORTOISE_HEIGHT + 1.2, z);
      this.confetti = new ConfettiFountain(this.scratch);
      this.scene.add(this.confetti.object);
      this.celebrationEndsAt = performance.now() + CELEBRATION_SECONDS * 1000;
      // Dolly-in target: never farther than the close-up radius, never
      // closer either (if the player is already tight on the tortoise we
      // leave their framing alone instead of zooming out). Both ends are
      // interpolated with easing over CELEBRATION_ZOOM_SECONDS.
      const currentRadius = this.camera.position.distanceTo(
        this.controls.target,
      );
      this.celebrationZoomStartRadius = currentRadius;
      this.celebrationZoomRadius = Math.min(currentRadius, CELEBRATION_ZOOM_RADIUS);
      this.celebrationZoomElapsed = 0;
      return;
    }
    this.celebratedWinnerId = null;
    this.celebrationEndsAt = 0;
    this.celebrationZoomRadius = 0;
    this.clearConfetti();
  }

  private clearConfetti(): void {
    if (!this.confetti) return;
    this.scene.remove(this.confetti.object);
    this.confetti.dispose();
    this.confetti = null;
  }

  /**
   * Orbital sweep plus dolly-in around controls.target during the
   * celebration. The pivot glides onto the winner and the radius eases
   * toward the close-up vantage, both via easeInOutCubic so nothing jars.
   */
  private applyCelebrationOrbit(deltaSeconds: number): void {
    // Ease the orbit pivot from wherever it was onto the winner's lane.
    this.celebrationPivotElapsed += deltaSeconds;
    const pivotT = Math.min(
      this.celebrationPivotElapsed / CELEBRATION_PIVOT_SECONDS,
      1,
    );
    this.controls.target.lerpVectors(
      this.celebrationPivotFrom,
      this.celebrationPivotTo,
      easeInOutCubic(pivotT),
    );

    this.scratchOffset.copy(this.camera.position).sub(this.controls.target);
    this.scratchSpherical.setFromVector3(this.scratchOffset);
    this.scratchSpherical.theta += CELEBRATION_ORBIT_SPEED * deltaSeconds;
    // Eased dolly-in between captured endpoints (constant-speed arc length
    // would feel mechanical; easeInOutCubic matches the other tweens).
    this.celebrationZoomElapsed += deltaSeconds;
    const zoomT = Math.min(
      this.celebrationZoomElapsed / CELEBRATION_ZOOM_SECONDS,
      1,
    );
    this.scratchSpherical.radius = THREE.MathUtils.lerp(
      this.celebrationZoomStartRadius,
      this.celebrationZoomRadius,
      easeInOutCubic(zoomT),
    );
    this.scratchSpherical.phi = THREE.MathUtils.clamp(
      this.scratchSpherical.phi,
      0.1,
      Math.PI / 2 - 0.05,
    );
    this.scratchOffset.setFromSpherical(this.scratchSpherical);
    this.camera.position.copy(this.controls.target).add(this.scratchOffset);
    this.camera.lookAt(this.controls.target);
  }

  focusOnWinner(): void {
    if (!this.state?.winnerId) return;
    const visual = this.tortoises.get(this.state.winnerId);
    if (!visual) return;
    this.controls.target.copy(
      this.scratch.set(
        this.distanceToX(visual.renderedDistance),
        TORTOISE_HEIGHT / 2,
        visual.mesh.position.z,
      ),
    );
  }

  resetCamera(): void {
    this.computeTrackFramePosition(this.camera.position);
    this.controls.target.set(0, 1, 0);
    this.controls.update();
  }

  /**
   * Starts an eased glide from the current pose to the track-framing pose.
   * Used for fresh races / roster changes so the camera never jumps.
   */
  private beginCameraReset(): void {
    this.tweenFromPosition.copy(this.camera.position);
    this.tweenFromTarget.copy(this.controls.target);
    this.computeTrackFramePosition(this.tweenToPosition);
    this.tweenToTarget.set(0, 1, 0);
    this.tweenElapsed = 0;
    this.cameraTweenActive = true;
  }

  /** Advances the easeOutCubic camera tween; flips off when complete. */
  private advanceCameraTween(deltaSeconds: number): void {
    this.tweenElapsed += deltaSeconds;
    const t = Math.min(this.tweenElapsed / CAMERA_RESET_TWEEN_SECONDS, 1);
    const eased = easeInOutCubic(t);
    this.camera.position.lerpVectors(
      this.tweenFromPosition,
      this.tweenToPosition,
      eased,
    );
    this.controls.target.lerpVectors(this.tweenFromTarget, this.tweenToTarget, eased);
    if (t >= 1) this.cameraTweenActive = false;
  }

  /** Destination pose that frames the entire track from the elevated side. */
  private computeTrackFramePosition(out: THREE.Vector3): void {
    // Frame the entire track: fit a bounding sphere around the course into
    // whichever field of view is tighter (vertical or horizontal).
    const halfTrack = this.trackLengthValue / 2;
    const halfWidth = halfTrack + 3; // start posts & finish band
    const halfDepth = LANE_WIDTH * 4 + 2;
    const radius = Math.sqrt(halfWidth * halfWidth + halfDepth * halfDepth + 4);

    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov =
      2 *
      Math.atan(
        Math.tan(vFov / 2) *
          Math.max(this.camera.aspect, Number.EPSILON),
      );
    const minFov = Math.min(vFov, hFov);
    // Slightly tighter than the bounding-sphere fit so the track fills more
    // of the frame while its corners stay comfortably inside the view.
    const distance = (radius / Math.sin(minFov / 2)) * 0.85;

    // Elevated ~35° looking at the track center from the side.
    const elevation = THREE.MathUtils.degToRad(35);
    out.set(
      0,
      Math.sin(elevation) * distance + 1,
      Math.cos(elevation) * distance,
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("blur", this.handleBlur);
    this.controls.removeEventListener("start", this.handleCameraInteraction);
    this.controls.dispose();
    this.clearConfetti();

    for (const disposable of this.disposables) disposable.dispose();
    this.disposables = [];

    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) {
          for (const m of material) m.dispose();
        } else {
          material.dispose();
        }
      }
    });
    if (this.modelTemplate) {
      this.disposeObject3D(this.modelTemplate);
      this.modelTemplate = null;
    }
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  // --- internals -------------------------------------------------------

  private static readonly PAN_KEYS = new Set([
    "w", "a", "s", "d",
    "arrowup", "arrowleft", "arrowdown", "arrowright",
  ]);

  /** Track WASD state without hijacking typing in form fields. */
  private setKey(event: KeyboardEvent, down: boolean): void {
    const key = event.key.toLowerCase();
    if (!TortoiseRaceScene.PAN_KEYS.has(key)) return;
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }
    if (down) this.pressedKeys.add(key);
    else this.pressedKeys.delete(key);
  }

  /**
   * Orbital keyboard control: A/D swing azimuth around the pivot, W/S change
   * elevation. The camera always looks at controls.target — it never pivots
   * in place or translates.
   */
  private applyKeyboardOrbit(deltaSeconds: number): void {
    if (this.pressedKeys.size === 0) return;

    let azimuthDelta = 0;
    let polarDelta = 0;
    if (this.pressedKeys.has("a") || this.pressedKeys.has("arrowleft")) azimuthDelta += 1;
    if (this.pressedKeys.has("d") || this.pressedKeys.has("arrowright")) azimuthDelta -= 1;
    if (this.pressedKeys.has("w") || this.pressedKeys.has("arrowup")) polarDelta -= 1;
    if (this.pressedKeys.has("s") || this.pressedKeys.has("arrowdown")) polarDelta += 1;
    if (azimuthDelta === 0 && polarDelta === 0) return;

    const azimuthSpeed = 1.6; // rad/s
    const polarSpeed = 1.0; // rad/s

    this.scratchOffset.copy(this.camera.position).sub(this.controls.target);
    this.scratchSpherical.setFromVector3(this.scratchOffset);
    this.scratchSpherical.theta += azimuthDelta * azimuthSpeed * deltaSeconds;
    this.scratchSpherical.phi = THREE.MathUtils.clamp(
      this.scratchSpherical.phi + polarDelta * polarSpeed * deltaSeconds,
      0.1,
      Math.PI / 2 - 0.05,
    );
    this.scratchOffset.setFromSpherical(this.scratchSpherical);
    this.camera.position.copy(this.controls.target).add(this.scratchOffset);
    this.camera.lookAt(this.controls.target);
  }

  private distanceToX(distance: number): number {
    // Start line at x = -trackLength/2, finish at +trackLength/2:
    // cubes spawn on the left and race to the right.
    return -this.trackLengthValue / 2 + distance;
  }

  private handleResize(container: HTMLElement): void {
    const width = container.clientWidth || 1;
    const height = container.clientHeight || 1;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    // updateStyle=true keeps the canvas CSS-sized to its container even at
    // devicePixelRatio > 1.
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = "block";
  }

  private buildEnvironment(): void {
    const trackLength = this.trackLengthValue;

    const groundGeometry = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x7ec850 });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.disposables.push(groundGeometry, groundMaterial);

    // Track surface
    const trackGeometry = new THREE.PlaneGeometry(trackLength + 8, LANE_WIDTH * 8 + 4);
    const trackMaterial = new THREE.MeshLambertMaterial({ color: 0xd9a066 });
    const track = new THREE.Mesh(trackGeometry, trackMaterial);
    track.rotation.x = -Math.PI / 2;
    track.position.y = 0.01;
    track.receiveShadow = true;
    this.scene.add(track);
    this.disposables.push(trackGeometry, trackMaterial);

    // Lane stripes
    const stripeGeometry = new THREE.PlaneGeometry(trackLength + 8, 0.12);
    const stripeMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.disposables.push(stripeGeometry, stripeMaterial);
    for (let i = 0; i <= 8; i += 1) {
      const stripe = new THREE.Mesh(stripeGeometry, stripeMaterial);
      stripe.rotation.x = -Math.PI / 2;
      stripe.position.set(0, 0.02, (i - 4) * LANE_WIDTH);
      this.scene.add(stripe);
    }

    // Finish line: checkered band across the track end
    const finishGroup = new THREE.Group();
    const tile = 0.25;
    const rows = Math.ceil((LANE_WIDTH * 8 + 4) / tile);
    const whiteGeometry = new THREE.PlaneGeometry(tile, tile);
    const blackGeometry = new THREE.PlaneGeometry(tile, tile);
    const whiteMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const blackMaterial = new THREE.MeshBasicMaterial({ color: 0x111111 });
    this.disposables.push(
      whiteGeometry,
      blackGeometry,
      whiteMaterial,
      blackMaterial,
    );
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < 2; col += 1) {
        const geometry = (row + col) % 2 === 0 ? whiteGeometry : blackGeometry;
        const material = (row + col) % 2 === 0 ? whiteMaterial : blackMaterial;
        const cell = new THREE.Mesh(geometry, material);
        cell.rotation.x = -Math.PI / 2;
        cell.position.set(
          // Near edge of the band sits exactly at the finish line (x = L/2,
          // i.e. the 5 m mark): winners step onto the checkered flag as they
          // cross, instead of already standing on it beforehand.
          this.trackLengthValue / 2 + col * tile + tile / 2,
          0.03,
          -(rows * tile) / 2 + row * tile + tile / 2,
        );
        finishGroup.add(cell);
      }
    }
    this.scene.add(finishGroup);

    // Start banner posts
    const postGeometry = new THREE.CylinderGeometry(0.15, 0.15, 4, 8);
    const postMaterial = new THREE.MeshLambertMaterial({ color: 0x8b5a2b });
    this.disposables.push(postGeometry, postMaterial);
    for (const z of [-(LANE_WIDTH * 4 + 2), LANE_WIDTH * 4 + 2]) {
      const post = new THREE.Mesh(postGeometry, postMaterial);
      post.position.set(-this.trackLengthValue / 2 - 1, 2, z);
      post.castShadow = true;
      this.scene.add(post);
    }

    // Lighting
    const hemi = new THREE.HemisphereLight(0xbfe3ff, 0x3f7a2f, 0.9);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff2d9, 1.6);
    sun.position.set(-30, 50, 25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const span = trackLength + 40;
    sun.shadow.camera.left = -span / 2;
    sun.shadow.camera.right = span / 2;
    sun.shadow.camera.top = span / 2;
    sun.shadow.camera.bottom = -span / 2;
    this.scene.add(sun);
  }

  private ensureTortoiseMeshes(participants: readonly Participant[]): void {
    const seen = new Set<string>();
    const laneCount = Math.max(participants.length, 1);
    participants.forEach((participant, index) => {
      seen.add(participant.id);
      // Re-derive the lane every sync so rosters that grow/shrink never
      // leave cubes stacked in one lane.
      const laneZ = (index - (laneCount - 1) / 2) * LANE_WIDTH;
      if (!this.tortoises.has(participant.id)) {
        const visual = this.createTortoiseVisual(index);
        visual.mesh.position.set(
          this.distanceToX(0),
          visual.baseY,
          laneZ,
        );
        this.attachNameLabel(visual, participant.name);
        this.scene.add(visual.mesh);
        this.tortoises.set(participant.id, visual);
      } else {
        const existing = this.tortoises.get(participant.id);
        if (existing) this.attachNameLabel(existing, participant.name);
      }
      const visual = this.tortoises.get(participant.id);
      if (visual) visual.mesh.position.z = laneZ;
    });
    // Remove visuals for participants no longer racing
    for (const [id, visual] of this.tortoises) {
      if (!seen.has(id)) {
        this.scene.remove(visual.mesh);
        this.disposeObject3D(visual.mesh);
        this.tortoises.delete(id);
      }
    }
  }

  /**
   * Builds one tortoise root from the loaded Blender model when available
   * (tinted per palette slot), falling back to a placeholder cube until the
   * GLB finishes loading.
   */
  private createTortoiseVisual(index: number): TortoiseVisual {
    const color = TORTOISE_PALETTE[index % TORTOISE_PALETTE.length] ?? 0xe74c3c;
    if (this.modelTemplate) {
      const root = this.modelTemplate.clone(true);
      root.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        // Own geometry copy so removing a single racer never disposes
        // buffers shared with the template or other tortoises.
        object.geometry = object.geometry.clone();
        if (object.name === SHELL_MESH_NAME) {
          // Per-racer shell tint (solid color, no texture).
          object.material = new THREE.MeshLambertMaterial({ color });
        } else {
          // Body keeps the authored textured look, but each racer needs its
          // own material instance so disposal stays per-racer.
          const source = object.material;
          object.material = Array.isArray(source)
            ? source.map((m) => m.clone())
            : source.clone();
        }
        object.castShadow = true;
      });
      return {
        mesh: root,
        baseY: 0,
        label: new THREE.Sprite(new THREE.SpriteMaterial()),
        labelName: "",
        renderedDistance: 0,
        targetDistance: 0,
      };
    }
    // Placeholder cube (fallback while the model loads)
    const geometry = new THREE.BoxGeometry(
      TORTOISE_SIZE,
      TORTOISE_HEIGHT,
      TORTOISE_SIZE * 0.8,
    );
    const material = new THREE.MeshLambertMaterial({ color });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    return {
      mesh,
      baseY: TORTOISE_HEIGHT / 2,
      label: new THREE.Sprite(new THREE.SpriteMaterial()),
      labelName: "",
      renderedDistance: 0,
      targetDistance: 0,
    };
  }

  /** Loads tortoise.glb once; scales it to lane size and grounds it at y=0. */
  private loadTortoiseModel(): Promise<void> {
    return new Promise((resolve) => {
      new GLTFLoader().load(
        tortoiseModelUrl,
        (gltf) => {
          if (this.disposed) {
            resolve();
            return;
          }
          const model = gltf.scene;
          model.updateMatrixWorld(true);
          this.modelBBox.setFromObject(model);
          // Scale so the tortoise fits its lane, center it on its origin in
          // x/z, and rest its feet on the ground plane.
          const scale = MODEL_SCALE;
          model.scale.setScalar(scale);
          const center = this.modelBBox.getCenter(new THREE.Vector3());
          model.position.set(
            -center.x * scale,
            -this.modelBBox.min.y * scale,
            -center.z * scale,
          );
          this.modelTemplate = model;
          // Rebuild any racers created as placeholder cubes.
          if (this.state && this.state.participants.length > 0) {
            this.rebuildAllTortoiseVisuals(this.state.participants);
          }
          resolve();
        },
        undefined,
        () => resolve(), // Keep cube placeholders if the model fails to load.
      );
    });
  }

  /**
   * Ensures the visual carries an up-to-date name billboard, parenting it to
   * the tortoise root so it rides along with movement and lane changes.
   */
  private attachNameLabel(visual: TortoiseVisual, name: string): void {
    if (visual.labelName === name && visual.label.parent === visual.mesh) return;
    if (visual.label.parent) visual.label.parent.remove(visual.label);
    this.disposeSprite(visual.label);
    visual.label = createNameSprite(name);
    visual.labelName = name;
    visual.label.position.set(0, LABEL_HEIGHT, 0);
    visual.mesh.add(visual.label);
  }

  private disposeSprite(sprite: THREE.Sprite): void {
    const material = sprite.material;
    material.map?.dispose();
    material.dispose();
  }

  /** Disposes geometries/materials under an object tree. */
  private disposeObject3D(root: THREE.Object3D): void {
    root.traverse((object) => {
      if (object instanceof THREE.Sprite) {
        this.disposeSprite(object);
        return;
      }
      if (object instanceof THREE.Mesh) {
        const material = object.material;
        if (Array.isArray(material)) {
          for (const m of material) m.dispose();
        } else {
          material.dispose();
        }
        // Racer geometries are per-instance clones (see createTortoiseVisual),
        // so disposing them here is always safe.
        object.geometry.dispose();
      }
    });
  }

  /** Swaps existing visuals for fresh ones built from the loaded template. */
  private rebuildAllTortoiseVisuals(participants: readonly Participant[]): void {
    for (const visual of this.tortoises.values()) {
      this.scene.remove(visual.mesh);
      this.disposeObject3D(visual.mesh);
    }
    this.tortoises.clear();
    this.ensureTortoiseMeshes(participants);
  }

  private frame(): void {
    const now = performance.now();
    const deltaSeconds = Math.min((now - this.lastFrameTime) / 1000, 0.1);
    this.lastFrameTime = now;
    if (this.cameraTweenActive) {
      // Re-frame glide owns the camera; skip keyboard orbit until done.
      this.advanceCameraTween(deltaSeconds);
    } else {
      this.applyKeyboardOrbit(deltaSeconds);
    }

    // Celebration: sweep the camera around the winner and keep confetti
    // streaming for the full window; afterwards stop emitting and let the
    // remaining particles fall away naturally.
    if (this.celebrationEndsAt !== 0) {
      if (now < this.celebrationEndsAt) {
        this.applyCelebrationOrbit(deltaSeconds);
      } else {
        this.celebrationEndsAt = 0;
        if (this.confetti) this.confetti.emitting = false;
      }
    }

    if (this.confetti) {
      this.confetti.update(deltaSeconds);
      if (this.confetti.done) this.clearConfetti();
    }

    // Exponential smoothing toward targets keeps motion fluid between ticks
    // without allocating per frame.
    const alpha = 0.12;
    for (const visual of this.tortoises.values()) {
      visual.renderedDistance +=
        (visual.targetDistance - visual.renderedDistance) * alpha;
      if (Math.abs(visual.targetDistance - visual.renderedDistance) < 0.001) {
        visual.renderedDistance = visual.targetDistance;
      }
      visual.mesh.position.x = this.distanceToX(visual.renderedDistance);
      // Little hop while moving
      const speed = Math.abs(visual.targetDistance - visual.renderedDistance);
      visual.mesh.position.y =
        visual.baseY + (speed > 0.01 ? Math.sin(performance.now() / 60) * 0.05 : 0);

      // Keep the name tag at a constant apparent size: scale it with the
      // camera distance so it reads the same at any zoom/orbit angle.
      const base = visual.label.userData.baseScale as
        | { width: number; height: number }
        | undefined;
      if (base) {
        this.scratch.copy(visual.mesh.position);
        this.scratch.y += LABEL_HEIGHT;
        const distance = this.camera.position.distanceTo(this.scratch);
        const factor = distance / LABEL_REF_DISTANCE;
        visual.label.scale.set(
          base.width * factor,
          base.height * factor,
          1,
        );
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}