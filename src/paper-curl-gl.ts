// Shared WebGL2 3D curved paper-curl mesh renderer + pure projection math.
// Used both by PDF (`src/pdf-webgl.ts`) directly on existing page textures and
// lazily by CBZ (`src/cbz.ts`) & direct-image fixed-layout EPUB (`src/epub.ts`)
// via a transient `<canvas>` overlay that frees GPU textures right after settle.
// Pure math functions avoid top-level DOM/window assumptions so Node tests can import directly.

import { computeCurlCylinderState } from "./page-turn.ts";

const PAPER_CURL_PI = Math.PI;
const PAPER_CURL_CAM_DIST_FACTOR = 2.25;
const PAPER_CURL_MAX_TILT_TAN = 0.78;
const PAPER_CURL_MAX_CONE_SIN_PHI = 0.22;

export interface GlUvRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GlRectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BookCoverSlotBox {
  x: number;
  y: number;
  width: number;
  height: number;
  radii: [number, number, number, number];
}

export interface BookCoverCurlSpec {
  mode: "open" | "close";
  virtualSplitSpread?: "from" | "to";
  visualDirection: 1 | -1;
  solo: BookCoverSlotBox;
  pairLeft: BookCoverSlotBox;
  pairRight: BookCoverSlotBox;
  hasGutter: boolean;
  gutterHalfWidthCss: number;
}

export interface MaskedSingleCurlSpec {
  fromBox: BookCoverSlotBox;
  toBox: BookCoverSlotBox;
  visualDirection: 1 | -1;
  uncurlIncoming: boolean;
}

export interface TwoPageSpreadCurlSpec {
  fromLeft: BookCoverSlotBox;
  fromRight: BookCoverSlotBox;
  toLeft: BookCoverSlotBox;
  toRight: BookCoverSlotBox;
  visualDirection: 1 | -1;
  fromHasGutter?: boolean;
  toHasGutter?: boolean;
  fromGutterHalfWidthCss?: number;
  toGutterHalfWidthCss?: number;
}

export interface TwoPageSpreadCurlFrameGeometry {
  spineX: number;
  frontBox: BookCoverSlotBox;
  backBox: BookCoverSlotBox;
  underLeftBox: BookCoverSlotBox;
  underRightBox: BookCoverSlotBox;
  underLeftClipBox: BookCoverSlotBox | null;
  underRightClipBox: BookCoverSlotBox | null;
  shadowFrontBox: BookCoverSlotBox;
  shadowBackBox: BookCoverSlotBox;
  isUniformUnderSpread: boolean;
  gutterHalfWidthCss: number;
  gutterOpacity: number;
  gutterYRange: [number, number] | null;
}

export interface MaskedSingleCurlFrameGeometry {
  peelRect: [number, number, number, number];
  peelRadii: [number, number, number, number];
  underRect: [number, number, number, number];
  underClipBox: BookCoverSlotBox;
  deskFootprint: BookCoverSlotBox;
}

/** Splits a normalized UV rect into its left or right horizontal half. */
export function composeGlUvHalf(
  base: GlUvRect | undefined,
  half: "left" | "right"
): GlUvRect {
  const b = base ?? { x: 0, y: 0, w: 1, h: 1 };
  const halfW = b.w * 0.5;
  return {
    x: half === "left" ? b.x : b.x + halfW,
    y: b.y,
    w: halfW,
    h: b.h,
  };
}

/**
 * Returns true when a single displayed page is a double-page landscape spread
 * substantially wider than `refMaxWidth`.
 */
export function isWideSingleSpreadComparedTo(
  wide: Pick<BookCoverSlotBox, "width" | "height">,
  refMaxWidth: number
): boolean {
  return (
    Number.isFinite(wide.width) &&
    Number.isFinite(wide.height) &&
    Number.isFinite(refMaxWidth) &&
    wide.width > 0 &&
    wide.height > 0 &&
    refMaxWidth > 0 &&
    wide.width > wide.height * 1.001 &&
    wide.width > refMaxWidth * 1.35
  );
}

export interface BookCoverCurlFrameGeometry {
  spineX: number;
  frontRect: [number, number, number, number];
  backRect: [number, number, number, number];
  underRect: [number, number, number, number];
  frontRadii: [number, number, number, number];
  backRadii: [number, number, number, number];
  underRadii: [number, number, number, number];
  underSide: "left" | "right";
  underGutterSide: "left" | "right" | null;
  gutterHalfWidthCss: number;
  gutterOpacity: number;
  shadowSides: [number, number];
  deskFootprint: BookCoverSlotBox;
}

export interface DirectImageUvInput {
  wrapperLeft: number;
  wrapperTop: number;
  wrapperWidth: number;
  wrapperHeight: number;
  imgLeft: number;
  imgTop: number;
  imgWidth: number;
  imgHeight: number;
  naturalWidth?: number;
  naturalHeight?: number;
  objectFit?: string;
  objectPosition?: string;
}

export interface RectBoxLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

function parseObjectPositionAxis(token: string, verticalAxis: boolean): number {
  const lower = token.trim().toLowerCase();
  if (lower === "center") return 0.5;
  if (!verticalAxis) {
    if (lower === "left") return 0;
    if (lower === "right") return 1;
  } else {
    if (lower === "top") return 0;
    if (lower === "bottom") return 1;
  }
  if (lower.endsWith("%")) {
    const pct = Number.parseFloat(lower.slice(0, -1));
    if (Number.isFinite(pct)) return pct / 100;
  }
  return 0.5;
}

/**
 * Parses a CSS `object-position` string (`center`, `left top`, `100% 50%`, etc.)
 * into normalized `[xFraction, yFraction]` alignment factors defaulting to `[0.5, 0.5]`.
 */
export function parseCssObjectPosition(raw: string | null | undefined): [number, number] {
  const tokens = (raw ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return [0.5, 0.5];
  if (tokens.length === 1) {
    const t = tokens[0];
    if (t === "top" || t === "bottom") {
      return [0.5, parseObjectPositionAxis(t, true)];
    }
    return [parseObjectPositionAxis(t, false), 0.5];
  }
  const first = tokens[0];
  const second = tokens[1];
  if (first === "top" || first === "bottom" || second === "left" || second === "right") {
    return [parseObjectPositionAxis(second, false), parseObjectPositionAxis(first, true)];
  }
  return [parseObjectPositionAxis(first, false), parseObjectPositionAxis(second, true)];
}

/**
 * Maps an `<img>` bounding rect measured inside an iframe's own CSS coordinate space
 * into parent-viewport CSS coordinates using the scaled `<iframe>` bounding rect.
 */
export function projectIframeImageRect(
  iframeRect: RectBoxLike,
  frameWidth: number,
  frameHeight: number,
  imgLocal: RectBoxLike
): RectBoxLike {
  const scaleX = iframeRect.width / Math.max(1, frameWidth);
  const scaleY = iframeRect.height / Math.max(1, frameHeight);
  return {
    left: iframeRect.left + imgLocal.left * scaleX,
    top: iframeRect.top + imgLocal.top * scaleY,
    width: imgLocal.width * scaleX,
    height: imgLocal.height * scaleY,
  };
}

/**
 * Computes normalized lighting and crease-AO multipliers matching `CURL_CONE_FS`.
 * Uses a symmetric overhead light `(0, -0.18, 0.984)` so LTR and RTL curved rolls darken evenly,
 * while guaranteeing exact `1.0` unshaded identity when `envelope <= 0` or on flat normals.
 */
export function computePaperCurlFlatLighting(
  nx: number,
  ny: number,
  nz: number,
  envelope: number,
  _radius: number,
  _axisDist: number
): { diffuseShade: number; creaseAO: number; combined: number } {
  const env = Math.max(0, Math.min(1, envelope));
  if (env <= 0.0001) {
    return { diffuseShade: 1, creaseAO: 1, combined: 1 };
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  const lx = 0.0;
  const ly = -0.18;
  const lz = 0.984;
  const lLen = Math.hypot(lx, ly, lz);
  const ndotl = (nx * lx + ny * ly + nz * lz) / (len * lLen);
  const wrapDiff = clamp01((ndotl + 0.25) / 1.25);
  const wrapFlat = clamp01((lz / lLen + 0.25) / 1.25);
  const shadeRatio = Math.pow(wrapDiff, 1.15) / Math.max(0.001, Math.pow(wrapFlat, 1.15));
  const rawDiffuse = Math.max(0.6, Math.min(1.02, 0.6 + 0.4 * shadeRatio));
  const bendEnv = clamp01(env * 1.4);
  const diffuseShade = 1 + (rawDiffuse - 1) * bendEnv;
  const creaseAO = 1;
  return {
    diffuseShade,
    creaseAO,
    combined: diffuseShade,
  };
}

/**
 * Computes the soft Gaussian cast shadow alpha underneath the lifted curl flap on both the resting
 * front sheet (`CURL_CONE_FS` Layer 1), the concave Zone 2 front curve, and across the spine
 * (`CURL_SHADOW_FS` `inBack`) from the 2D signed distance to the folded Zone 3 paper flap.
 * Smooth across `nCoord = 0` so Zone 1 and Zone 2 meet without a crease jump or slope kink.
 */
export function computePaperCurlUnderFlapShadow(input: {
  nCoord: number;
  tCoord: number;
  frontW: number;
  frontH: number;
  axisS0: number;
  nxL: number;
  nyL: number;
  r0: number;
  sPhi: number;
  shadowAlpha: number;
}): number {
  if (input.r0 <= 0.001 || input.shadowAlpha <= 0.001) {
    return 0;
  }
  const rLocal = Math.max(2, input.r0 + input.sPhi * input.tCoord);
  const nClamped = Math.min(input.nCoord, rLocal * 1.1);
  let nFlatOver: number;
  let tFlatOver: number;
  if (Math.abs(input.sPhi) < 0.003) {
    nFlatOver = PAPER_CURL_PI * input.r0 - nClamped;
    tFlatOver = input.tCoord;
  } else {
    const signS = input.sPhi >= 0 ? 1 : -1;
    const absS = Math.abs(input.sPhi);
    const cPhi = Math.sqrt(Math.max(0, 1 - input.sPhi * input.sPhi));
    const cos2 = Math.max(0.05, cPhi * cPhi - input.sPhi * input.sPhi);
    const coneDistL = input.r0 / Math.max(1e-5, absS);
    const tC = signS * input.tCoord;
    const uApex = coneDistL + tC;
    if (uApex <= 0.001) {
      return 0;
    }
    const alongTop = uApex / cos2;
    const negN = -nClamped;
    const rho = Math.hypot(alongTop, negN);
    const th = PAPER_CURL_PI * absS + Math.atan2(negN, alongTop);
    const dAlong = alongTop - coneDistL;
    const rhoMinusL =
      (2 * coneDistL * dAlong + dAlong * dAlong + negN * negN) / Math.max(1e-4, rho + coneDistL);
    const sinHalf = Math.sin(0.5 * th);
    nFlatOver = rho * Math.sin(th);
    tFlatOver = signS * (rhoMinusL * Math.cos(th) - 2 * coneDistL * sinHalf * sinHalf);
  }
  const sOver = input.axisS0 + nFlatOver * input.nxL - tFlatOver * input.nyL;
  const yOver = nFlatOver * input.nyL + tFlatOver * input.nxL;
  const halfW = 0.5 * input.frontW;
  const halfH = 0.5 * input.frontH;
  const qx = Math.abs(sOver - halfW) - halfW;
  const qy = Math.abs(yOver) - halfH;
  const sdFlap = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const sigma = Math.max(10, rLocal * 0.6 + 4);
  const x = -sdFlap / Math.max(0.001, sigma * Math.SQRT2);
  const s = Math.sign(x);
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax));
  const cov = clamp01(0.5 + 0.5 * s * y);
  return input.shadowAlpha * cov;
}

/**
 * Computes the normalized texture UV rectangle `{ x, y, w, h }` corresponding to
 * `[0, 1] x [0, 1]` of a page wrapper around a direct-image `<img>` (including
 * `200%`-wide half-spread crops, `contain`, `cover`, and `object-position`).
 */
export function computeDirectImageUvRect(input: DirectImageUvInput): GlUvRect {
  const wrapW = Math.max(1, input.wrapperWidth);
  const wrapH = Math.max(1, input.wrapperHeight);
  let drawLeft = input.imgLeft;
  let drawTop = input.imgTop;
  let drawW = Math.max(1, input.imgWidth);
  let drawH = Math.max(1, input.imgHeight);

  const natW = input.naturalWidth ?? 0;
  const natH = input.naturalHeight ?? 0;
  const fit = (input.objectFit || "fill").toLowerCase();

  if (natW > 0 && natH > 0 && (fit === "contain" || fit === "cover" || fit === "scale-down")) {
    const natAspect = natW / natH;
    const boxAspect = drawW / drawH;
    let contentW = drawW;
    let contentH = drawH;

    if (fit === "contain" || fit === "scale-down") {
      if (natAspect > boxAspect) {
        contentH = drawW / natAspect;
      } else {
        contentW = drawH * natAspect;
      }
      if (fit === "scale-down" && natW <= drawW && natH <= drawH) {
        contentW = natW;
        contentH = natH;
      }
    } else if (fit === "cover") {
      if (natAspect > boxAspect) {
        contentW = drawH * natAspect;
      } else {
        contentH = drawW / natAspect;
      }
    }

    const [posX, posY] = parseCssObjectPosition(input.objectPosition);
    drawLeft += (drawW - contentW) * posX;
    drawTop += (drawH - contentH) * posY;
    drawW = Math.max(1, contentW);
    drawH = Math.max(1, contentH);
  }

  return {
    x: (input.wrapperLeft - drawLeft) / drawW,
    y: (input.wrapperTop - drawTop) / drawH,
    w: wrapW / drawW,
    h: wrapH / drawH,
  };
}

export interface PaperCurlMeshPointInput {
  u: number;
  v: number;
  frontX: number;
  frontY: number;
  frontW: number;
  frontH: number;
  backX: number;
  backY: number;
  backW: number;
  backH: number;
  spineX: number;
  easedT: number;
  radius: number;
  tiltTan: number;
  coneStrength?: number;
  visualDirection: 1 | -1;
  isTwoPage: boolean;
  uncurlIncoming: boolean;
}

export interface PaperCurlMeshPointResult {
  worldX: number;
  worldY: number;
  worldZ: number;
  screenX: number;
  screenY: number;
  persp: number;
  nx: number;
  ny: number;
  nz: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampRange(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Clamps diagonal crease tangent so the spine (`u = 0`, or the resting outer edge on
 * backward single-page uncurls) stays completely flat on the desk at every curl phase.
 */
export function computeEffectivePaperCurlTiltTan(
  tiltTan: number,
  axisS0: number,
  frontW: number,
  frontH: number,
  uncurlIncoming: boolean
): number {
  const safeW = Math.max(1, frontW);
  const safeH = Math.max(1, frontH);
  const distToRest = uncurlIncoming ? Math.max(0, safeW - axisS0) : Math.max(0, axisS0);
  const maxAllowed = Math.min(PAPER_CURL_MAX_TILT_TAN, (1.92 * distToRest) / safeH);
  if (!Number.isFinite(tiltTan) || maxAllowed <= 0) return 0;
  return clampRange(tiltTan, -maxAllowed, maxAllowed);
}

/**
 * Resolves crease intersection `axisS0` and clamped angle `effTan` so peeling starts smoothly
 * right at the grabbed corner at `easedT -> 0` (no horizontal jump on slow drags) while keeping
 * the two-page center spine (`u = 0`) flat on the desk at all times.
 */
export function computePaperCurlCreaseParams(
  easedT: number,
  tiltTan: number,
  frontW: number,
  frontH: number,
  uncurlIncoming: boolean
): { axisS0: number; effTan: number } {
  const safeW = Math.max(1, frontW);
  const safeH = Math.max(1, frontH);
  const t = clamp01(easedT);
  const p = uncurlIncoming ? t : 1 - t;
  const rawTilt = Number.isFinite(tiltTan) ? tiltTan : 0;

  if (!uncurlIncoming) {
    const maxAllowed = Math.min(
      PAPER_CURL_MAX_TILT_TAN,
      (1.92 * p * safeW) / Math.max(1, safeH * (1 - 0.96 * p))
    );
    const effTan = maxAllowed > 0 ? clampRange(rawTilt, -maxAllowed, maxAllowed) : 0;
    const axisS0 = p * (safeW + 0.5 * safeH * Math.abs(effTan));
    return { axisS0, effTan };
  }

  const distToRest = Math.max(0, 1 - p);
  const maxAllowed = Math.min(PAPER_CURL_MAX_TILT_TAN, (1.92 * distToRest * safeW) / safeH);
  const effTan = maxAllowed > 0 ? clampRange(rawTilt, -maxAllowed, maxAllowed) : 0;
  return { axisS0: p * safeW, effTan };
}

/**
 * Computes signed cone half-angle `sin(phi)` bounded relative to `radius / frontH` so the
 * cone apex never enters the visible page rectangle at any drag speed or curl radius.
 */
export function computePaperCurlConeSinPhi(
  coneStrength: number,
  radius: number,
  frontH: number
): number {
  if (!Number.isFinite(radius) || radius <= 0.001) return 0;
  if (!Number.isFinite(coneStrength) || Math.abs(coneStrength) < 1e-4) return 0;
  const safeH = Math.max(1, frontH);
  const maxSinPhi = Math.min(PAPER_CURL_MAX_CONE_SIN_PHI, (0.68 * radius) / (0.55 * safeH));
  return clampRange(coneStrength, -1, 1) * maxSinPhi;
}

/** Combines drag angle and vertical grab position into signed cone flare strength in `[-1, 1]`. */
export function computePaperCurlConeStrength(tiltTan: number, grabYFraction: number): number {
  const grabBias = (clamp01(Number.isFinite(grabYFraction) ? grabYFraction : 0.5) - 0.5) * 2;
  const tiltBias = clampRange(
    (Number.isFinite(tiltTan) ? tiltTan : 0) / PAPER_CURL_MAX_TILT_TAN,
    -1,
    1
  );
  return clampRange(0.65 * tiltBias + 0.55 * grabBias, -1, 1);
}

/**
 * Mirrors the per-pixel shader's isometric 3D perspective cone/cylinder paper lift math
 * in TypeScript so unit tests can assert exact isometry, ray-trace parity, and 2D tracking.
 */
export function computePaperCurlMeshPoint(
  input: PaperCurlMeshPointInput
): PaperCurlMeshPointResult {
  const u = clamp01(input.u);
  const v = clamp01(input.v);
  const frontW = Math.max(1, input.frontW);
  const frontH = Math.max(1, input.frontH);
  const backW = Math.max(1, input.backW);
  const backH = Math.max(1, input.backH);
  const t = clamp01(input.easedT);
  const r = Math.max(0, input.radius);
  const envelope = t <= 0 || t >= 1 ? 0 : Math.max(0, Math.sin(PAPER_CURL_PI * t));
  const s = u * frontW;
  const yRel = (v - 0.5) * frontH;
  const midY = input.frontY + 0.5 * frontH;

  const isTwoPage = input.isTwoPage;
  const flatOnLeft = input.visualDirection > 0 !== input.uncurlIncoming;
  const positiveAxis = isTwoPage ? input.visualDirection > 0 : flatOnLeft;
  const turnSign = positiveAxis ? 1 : -1;
  const anchorX = isTwoPage
    ? input.spineX
    : flatOnLeft
      ? input.frontX
      : input.frontX + frontW;

  const { axisS0, effTan } = computePaperCurlCreaseParams(
    t,
    input.tiltTan,
    frontW,
    frontH,
    input.uncurlIncoming
  );
  const alpha = Math.atan(effTan);
  const nxL = Math.cos(alpha);
  const nyL = Math.sin(alpha);

  const nFlat = (s - axisS0) * nxL + yRel * nyL;
  const tFlat = -(s - axisS0) * nyL + yRel * nxL;
  const sPhi = computePaperCurlConeSinPhi(input.coneStrength ?? 0, r, frontH);
  const cPhi = Math.sqrt(Math.max(0, 1 - sPhi * sPhi));
  const cos2 = cPhi * cPhi - sPhi * sPhi;

  let n3 = nFlat;
  let t3 = tFlat;
  let z3 = 0;
  let nx = 0;
  let ny = 0;
  let nz = 1;

  if (r > 0.001 && nFlat > 0) {
    if (Math.abs(sPhi) < 0.003) {
      const arcLen = PAPER_CURL_PI * r;
      if (nFlat < arcLen) {
        const beta = nFlat / r;
        const sinB = Math.sin(beta);
        const cosB = Math.cos(beta);
        n3 = r * sinB;
        t3 = tFlat;
        z3 = r * (1 - cosB);
        nx = turnSign * (-sinB * nxL);
        ny = -sinB * nyL;
        nz = cosB;
      } else {
        n3 = -(nFlat - arcLen);
        t3 = tFlat;
        z3 = 2 * r;
        nx = 0;
        ny = 0;
        nz = -1;
      }
    } else {
      const signS = sPhi >= 0 ? 1 : -1;
      const absS = Math.abs(sPhi);
      const coneDistL = r / absS;
      const uA = coneDistL + signS * tFlat;
      if (uA > 1e-3) {
        const rho = Math.hypot(uA, nFlat);
        const thetaFlat = Math.atan2(nFlat, uA);
        const maxConeTheta = PAPER_CURL_PI * absS;
        if (thetaFlat < maxConeTheta) {
          const beta = thetaFlat / absS;
          const sinB = Math.sin(beta);
          const cosB = Math.cos(beta);
          n3 = rho * absS * sinB;
          t3 = signS * (rho * (cPhi * cPhi + absS * absS * cosB) - coneDistL);
          z3 = rho * absS * cPhi * (1 - cosB);
          const nC = -cPhi * sinB;
          const tC = sPhi * cPhi * (1 - cosB);
          nx = turnSign * (nC * nxL - tC * nyL);
          ny = nC * nyL + tC * nxL;
          nz = sPhi * sPhi + cPhi * cPhi * cosB;
        } else {
          const thetaOver = thetaFlat - maxConeTheta;
          n3 = -rho * Math.sin(thetaOver);
          t3 = signS * (rho * Math.cos(thetaOver) * cos2 - coneDistL);
          z3 = rho * Math.cos(thetaOver) * (2 * absS * cPhi);
          const tC = 2 * sPhi * cPhi;
          nx = turnSign * (-tC * nyL);
          ny = tC * nxL;
          nz = -cos2;
        }
      }
    }
  }

  let xLocal = axisS0 + n3 * nxL - t3 * nyL;
  let yLocal = n3 * nyL + t3 * nxL;

  if (isTwoPage && t >= 0.9999) {
    xLocal = -s * (backW / frontW);
    yLocal = input.backY + v * backH - midY;
    z3 = 0;
    nx = 0;
    ny = 0;
    nz = -1;
  }

  const worldX = anchorX + turnSign * xLocal;
  const worldY = midY + yLocal;
  const worldZ = envelope <= 0 ? 0 : Math.max(0, z3);

  const camCenterX = isTwoPage ? input.spineX : input.frontX + frontW * 0.5;
  const camCenterY = midY;
  const maxSpan = Math.max(isTwoPage ? frontW + backW : frontW, frontH);
  const camDist = Math.max(600, PAPER_CURL_CAM_DIST_FACTOR * maxSpan);
  const persp = worldZ === 0 ? 1 : camDist / Math.max(1, camDist - worldZ);

  const screenX = camCenterX + (worldX - camCenterX) * persp;
  const screenY = camCenterY + (worldY - camCenterY) * persp;

  return {
    worldX,
    worldY,
    worldZ,
    screenX,
    screenY,
    persp,
    nx,
    ny,
    nz,
  };
}

export interface PaperCurlConeRaycastHit {
  k: number;
  zone: 1 | 2 | 3;
  u: number;
  v: number;
  isFront: boolean;
}

/**
 * Pure TypeScript reference implementation of `CURL_CONE_FS`'s 3D perspective cone raycast,
 * returning sorted camera-ray intersections (`0 < u,v < 1`) to verify shader parity in tests.
 */
export function raycastPaperCurlConePoint(
  screenX: number,
  screenY: number,
  cfg: {
    frontX: number;
    frontY: number;
    frontW: number;
    frontH: number;
    backW: number;
    spineX: number;
    easedT: number;
    radius: number;
    tiltTan: number;
    coneStrength?: number;
    visualDirection: 1 | -1;
    isTwoPage: boolean;
    uncurlIncoming: boolean;
  }
): PaperCurlConeRaycastHit[] {
  const frontW = Math.max(1, cfg.frontW);
  const frontH = Math.max(1, cfg.frontH);
  const backW = Math.max(1, cfg.backW);
  const t = clamp01(cfg.easedT);
  const r0 = t <= 0 || t >= 1 ? 0 : Math.max(0, cfg.radius);

  const flatOnLeft = cfg.visualDirection > 0 !== cfg.uncurlIncoming;
  const positiveAxis = cfg.isTwoPage ? cfg.visualDirection > 0 : flatOnLeft;
  const turnSign = positiveAxis ? 1 : -1;
  const anchorX = cfg.isTwoPage ? cfg.spineX : flatOnLeft ? cfg.frontX : cfg.frontX + frontW;
  const { axisS0, effTan } = computePaperCurlCreaseParams(
    t,
    cfg.tiltTan,
    frontW,
    frontH,
    cfg.uncurlIncoming
  );
  const alpha = Math.atan(effTan);
  const nxL = Math.cos(alpha);
  const nyL = Math.sin(alpha);
  const midY = cfg.frontY + 0.5 * frontH;

  const camX = cfg.isTwoPage ? cfg.spineX : cfg.frontX + 0.5 * frontW;
  const camY = midY;
  const maxSpan = Math.max(cfg.isTwoPage ? frontW + backW : frontW, frontH);
  const camDist = Math.max(600, PAPER_CURL_CAM_DIST_FACTOR * maxSpan);

  const oxL = turnSign * (camX - anchorX) - axisS0;
  const dxL = turnSign * (screenX - camX);
  const dyL = screenY - camY;

  const nO = oxL * nxL;
  const tO = -oxL * nyL;
  const zO = camDist;
  const nD = dxL * nxL + dyL * nyL;
  const tD = -dxL * nyL + dyL * nxL;
  const zD = -camDist;

  const sPhi = computePaperCurlConeSinPhi(cfg.coneStrength ?? 0, r0, frontH);
  const cPhi = Math.sqrt(Math.max(0, 1 - sPhi * sPhi));
  const cos2 = cPhi * cPhi - sPhi * sPhi;

  const toUv = (nFlat: number, tFlat: number): { u: number; v: number } => {
    const s = axisS0 + nFlat * nxL - tFlat * nyL;
    const yRel = nFlat * nyL + tFlat * nxL;
    return { u: s / frontW, v: yRel / frontH + 0.5 };
  };

  const hits: PaperCurlConeRaycastHit[] = [];

  if (r0 > 0.001) {
    // Zone 3: upper tangent plane `cos2 * z - 2 * cPhi * (r0 + sPhi * t) = 0`.
    const denom = cos2 * zD - 2 * cPhi * sPhi * tD;
    if (Math.abs(denom) > 1e-7) {
      const k = (2 * cPhi * (r0 + sPhi * tO) - cos2 * zO) / denom;
      if (k > 0.01 && k < 1.0) {
        const n = nO + k * nD;
        const tc = tO + k * tD;
        const z = zO + k * zD;
        let uv: { u: number; v: number } | null = null;
        if (Math.abs(sPhi) < 0.003) {
          if (n <= 1e-4) uv = toUv(PAPER_CURL_PI * r0 - n, tc);
        } else {
          const signS = sPhi >= 0 ? 1 : -1;
          const absS = Math.abs(sPhi);
          const coneDistL = r0 / absS;
          const u3 = coneDistL + signS * tc;
          const alongTop = u3 * cos2 + z * (2 * absS * cPhi);
          if (n <= 1e-4 && alongTop > 1e-3) {
            const negN = Math.max(0, -n);
            const rho = Math.hypot(alongTop, negN);
            const thetaFlat = PAPER_CURL_PI * absS + Math.atan2(negN, alongTop);
            const dAlong = alongTop - coneDistL;
            const rhoMinusL = (2 * coneDistL * dAlong + dAlong * dAlong + negN * negN) / (rho + coneDistL);
            const sinHalf = Math.sin(0.5 * thetaFlat);
            const tFlatC = rhoMinusL * Math.cos(thetaFlat) - 2 * coneDistL * sinHalf * sinHalf;
            uv = toUv(rho * Math.sin(thetaFlat), signS * tFlatC);
          }
        }
        if (uv && uv.u >= -1e-4 && uv.u <= 1 + 1e-4 && uv.v >= -1e-4 && uv.v <= 1 + 1e-4) {
          const nDot = -2 * sPhi * cPhi * tD + cos2 * zD;
          hits.push({ k, zone: 3, u: uv.u, v: uv.v, isFront: nDot >= 0 });
        }
      }
    }

    // Zone 2: cone / cylinder quadratic.
    const A = cPhi * cPhi * nD * nD + cos2 * zD * zD - 2 * cPhi * sPhi * tD * zD;
    const B =
      2 * (cPhi * cPhi * nO * nD + cos2 * zO * zD - cPhi * (r0 * zD + sPhi * (tO * zD + tD * zO)));
    const C = cPhi * cPhi * nO * nO + cos2 * zO * zO - 2 * cPhi * (r0 + sPhi * tO) * zO;
    const disc = B * B - 4 * A * C;
    if (disc >= 0 && Math.abs(A) > 1e-9) {
      const sq = Math.sqrt(disc);
      for (const k of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
        if (k <= 0.01 || k > 1.0005) continue;
        const n = nO + k * nD;
        const tc = tO + k * tD;
        const z = zO + k * zD;
        if (r0 + sPhi * tc <= 1e-3) continue;
        let uv: { u: number; v: number } | null = null;
        let beta = 0;
        if (Math.abs(sPhi) < 0.003) {
          beta = Math.atan2(n, r0 - z);
          if (beta >= -1e-4 && beta <= PAPER_CURL_PI + 1e-4) {
            uv = toUv(r0 * clampRange(beta, 0, PAPER_CURL_PI), tc);
          }
        } else {
          const signS = sPhi >= 0 ? 1 : -1;
          const absS = Math.abs(sPhi);
          const coneDistL = r0 / absS;
          const tC = signS * tc;
          const u3 = coneDistL + tC;
          const b2Comp = absS * u3 - cPhi * z;
          beta = Math.atan2(n, b2Comp);
          if (beta >= -1e-4 && beta <= PAPER_CURL_PI + 1e-4) {
            const rho = Math.hypot(n, u3, z);
            const thetaFlat = clampRange(beta, 0, PAPER_CURL_PI) * absS;
            const rhoMinusL = (2 * coneDistL * tC + tC * tC + n * n + z * z) / (rho + coneDistL);
            const sinHalf = Math.sin(0.5 * thetaFlat);
            const tFlatC = rhoMinusL * Math.cos(thetaFlat) - 2 * coneDistL * sinHalf * sinHalf;
            uv = toUv(rho * Math.sin(thetaFlat), signS * tFlatC);
          }
        }
        if (uv && uv.u >= -1e-4 && uv.u <= 1 + 1e-4 && uv.v >= -1e-4 && uv.v <= 1 + 1e-4) {
          const bClamped = clampRange(beta, 0, PAPER_CURL_PI);
          const sinB = Math.sin(bClamped);
          const cosB = Math.cos(bClamped);
          const nFrontN = -cPhi * sinB;
          const nFrontT = sPhi * cPhi * (1 - cosB);
          const nFrontZ = sPhi * sPhi + cPhi * cPhi * cosB;
          const facing = -(nFrontN * nD + nFrontT * tD + nFrontZ * zD);
          hits.push({ k, zone: 2, u: uv.u, v: uv.v, isFront: facing >= 0 });
        }
      }
    }
  }

  // Zone 1: flat sheet on desk (`z = 0`, `k = 1`).
  const n1 = nO + nD;
  const t1 = tO + tD;
  if (r0 <= 0.001 || n1 <= 1e-4) {
    const uv = toUv(n1, t1);
    if (uv.u >= -1e-4 && uv.u <= 1 + 1e-4 && uv.v >= -1e-4 && uv.v <= 1 + 1e-4) {
      hits.push({ k: 1, zone: 1, u: uv.u, v: uv.v, isFront: true });
    }
  }

  hits.sort((a, b) => a.k - b.k);
  return hits;
}

function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Returns non-overlapping outer shadow border strips around a page's opaque interior
 * clipped to `[0, clipW] x [0, clipH]`, skipping shadow math on hidden interior pixels.
 */
export function computeGlShadowBorderStrips(
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  margin: number,
  offsetY: number,
  clipW: number,
  clipH: number,
  insetPx = 4
): GlRectBox[] {
  if (boxW <= 0 || boxH <= 0 || clipW <= 0 || clipH <= 0) {
    return [];
  }
  const safeInset = Math.max(0, insetPx);
  const innerX0 = boxX + safeInset;
  const innerY0 = boxY + safeInset;
  const innerX1 = boxX + boxW - safeInset;
  const innerY1 = boxY + boxH - safeInset;
  const hasInterior = innerX1 > innerX0 && innerY1 > innerY0;

  if (hasInterior && innerX0 <= 0 && innerY0 <= 0 && innerX1 >= clipW && innerY1 >= clipH) {
    return [];
  }

  const shiftedY = boxY + offsetY;
  const ox0 = Math.max(0, boxX - margin);
  const oy0 = Math.max(0, shiftedY - margin);
  const ox1 = Math.min(clipW, boxX + boxW + margin);
  const oy1 = Math.min(clipH, shiftedY + boxH + margin);
  if (ox1 <= ox0 || oy1 <= oy0) {
    return [];
  }

  if (!hasInterior) {
    return [{ x: ox0, y: oy0, w: ox1 - ox0, h: oy1 - oy0 }];
  }

  const hx0 = Math.max(ox0, Math.min(ox1, innerX0));
  const hy0 = Math.max(oy0, Math.min(oy1, innerY0));
  const hx1 = Math.max(ox0, Math.min(ox1, innerX1));
  const hy1 = Math.max(oy0, Math.min(oy1, innerY1));
  if (hx1 <= hx0 || hy1 <= hy0) {
    return [{ x: ox0, y: oy0, w: ox1 - ox0, h: oy1 - oy0 }];
  }

  const strips: GlRectBox[] = [];
  if (hy0 > oy0) {
    strips.push({ x: ox0, y: oy0, w: ox1 - ox0, h: hy0 - oy0 });
  }
  if (oy1 > hy1) {
    strips.push({ x: ox0, y: hy1, w: ox1 - ox0, h: oy1 - hy1 });
  }
  if (hx0 > ox0 && hy1 > hy0) {
    strips.push({ x: ox0, y: hy0, w: hx0 - ox0, h: hy1 - hy0 });
  }
  if (ox1 > hx1 && hy1 > hy0) {
    strips.push({ x: hx1, y: hy0, w: ox1 - hx1, h: hy1 - hy0 });
  }
  return strips;
}

/**
 * Checks whether a solo page transitioning to/from a two-page spread is a portrait/single
 * cover or end leaf (eligible for smooth book-opening/closing curl) vs a full-width landscape spread.
 */
export function isBookCoverSoloEligible(
  solo: Pick<BookCoverSlotBox, "width" | "height">,
  pairLeft: Pick<BookCoverSlotBox, "width" | "height">,
  pairRight: Pick<BookCoverSlotBox, "width" | "height">,
  soloIsLandscape?: boolean
): boolean {
  if (soloIsLandscape === true) return false;
  if (
    !Number.isFinite(solo.width) ||
    !Number.isFinite(solo.height) ||
    solo.width <= 0 ||
    solo.height <= 0 ||
    !Number.isFinite(pairLeft.width) ||
    !Number.isFinite(pairLeft.height) ||
    pairLeft.width <= 0 ||
    pairLeft.height <= 0 ||
    !Number.isFinite(pairRight.width) ||
    !Number.isFinite(pairRight.height) ||
    pairRight.width <= 0 ||
    pairRight.height <= 0
  ) {
    return false;
  }
  if (
    soloIsLandscape === undefined &&
    solo.width > solo.height * 1.001 &&
    solo.width > Math.max(pairLeft.width, pairRight.width) * 1.35
  ) {
    return false;
  }
  return true;
}

function splitBookCoverSlotBox(box: BookCoverSlotBox): [BookCoverSlotBox, BookCoverSlotBox] {
  const halfW = Math.max(1, box.width * 0.5);
  return [
    {
      x: box.x,
      y: box.y,
      width: halfW,
      height: box.height,
      radii: [box.radii[0], 0, 0, box.radii[3]],
    },
    {
      x: box.x + halfW,
      y: box.y,
      width: Math.max(1, box.width - halfW),
      height: box.height,
      radii: [0, box.radii[1], box.radii[2], 0],
    },
  ];
}

function slotBoxesDiffer(a: BookCoverSlotBox, b: BookCoverSlotBox): boolean {
  return (
    Math.abs(a.x - b.x) > 1 ||
    Math.abs(a.y - b.y) > 1 ||
    Math.abs(a.width - b.width) > 1 ||
    Math.abs(a.height - b.height) > 1
  );
}

function lerpSlotBox(a: BookCoverSlotBox, b: BookCoverSlotBox, t: number): BookCoverSlotBox {
  return {
    x: lerpScalar(a.x, b.x, t),
    y: lerpScalar(a.y, b.y, t),
    width: Math.max(1, lerpScalar(a.width, b.width, t)),
    height: Math.max(1, lerpScalar(a.height, b.height, t)),
    radii: [
      lerpScalar(a.radii[0], b.radii[0], t),
      lerpScalar(a.radii[1], b.radii[1], t),
      lerpScalar(a.radii[2], b.radii[2], t),
      lerpScalar(a.radii[3], b.radii[3], t),
    ],
  };
}

/**
 * Builds a `BookCoverCurlSpec` for a `1<->2` transition (when the solo page is not a wide
 * landscape spread) or a `1<->1` transition between a narrow single page and a wide double-page
 * landscape spread (virtually split into left/right halves).
 */
export function buildBookCoverCurlSpec(
  fromSlots: readonly BookCoverSlotBox[],
  toSlots: readonly BookCoverSlotBox[],
  visualDirection: 1 | -1,
  hasGutter: boolean,
  gutterHalfWidthCss: number,
  soloIsLandscape?: boolean
): BookCoverCurlSpec | null {
  if (fromSlots.length === 1 && toSlots.length === 1) {
    if (soloIsLandscape === true) return null;
    const fromSlot = fromSlots[0]!;
    const toSlot = toSlots[0]!;
    if (isWideSingleSpreadComparedTo(toSlot, fromSlot.width)) {
      const [pairLeft, pairRight] = splitBookCoverSlotBox(toSlot);
      if (!isBookCoverSoloEligible(fromSlot, pairLeft, pairRight, soloIsLandscape)) {
        return null;
      }
      return {
        mode: "open",
        virtualSplitSpread: "to",
        visualDirection,
        solo: fromSlot,
        pairLeft,
        pairRight,
        hasGutter: false,
        gutterHalfWidthCss: 0,
      };
    }
    if (isWideSingleSpreadComparedTo(fromSlot, toSlot.width)) {
      const [pairLeft, pairRight] = splitBookCoverSlotBox(fromSlot);
      if (!isBookCoverSoloEligible(toSlot, pairLeft, pairRight, soloIsLandscape)) {
        return null;
      }
      return {
        mode: "close",
        virtualSplitSpread: "from",
        visualDirection,
        solo: toSlot,
        pairLeft,
        pairRight,
        hasGutter: false,
        gutterHalfWidthCss: 0,
      };
    }
    return null;
  }

  let mode: "open" | "close";
  let solo: BookCoverSlotBox;
  let pairLeft: BookCoverSlotBox;
  let pairRight: BookCoverSlotBox;

  if (fromSlots.length === 1 && toSlots.length === 2) {
    mode = "open";
    solo = fromSlots[0]!;
    pairLeft = toSlots[0]!;
    pairRight = toSlots[1]!;
  } else if (fromSlots.length === 2 && toSlots.length === 1) {
    mode = "close";
    solo = toSlots[0]!;
    pairLeft = fromSlots[0]!;
    pairRight = fromSlots[1]!;
  } else {
    return null;
  }

  if (!isBookCoverSoloEligible(solo, pairLeft, pairRight, soloIsLandscape)) {
    return null;
  }

  return {
    mode,
    visualDirection,
    solo,
    pairLeft,
    pairRight,
    hasGutter,
    gutterHalfWidthCss: Math.max(0, Number.isFinite(gutterHalfWidthCss) ? gutterHalfWidthCss : 0),
  };
}

/** Builds a masked single-page curl spec when two `1->1` pages differ noticeably in size or position. */
export function buildMaskedSingleCurlSpec(
  fromSlot: BookCoverSlotBox,
  toSlot: BookCoverSlotBox,
  visualDirection: 1 | -1,
  turnDirection: 1 | -1
): MaskedSingleCurlSpec | null {
  if (!slotBoxesDiffer(fromSlot, toSlot)) {
    return null;
  }
  return {
    fromBox: fromSlot,
    toBox: toSlot,
    visualDirection,
    uncurlIncoming: turnDirection < 0,
  };
}

/**
 * Computes eased masking bounds and hinge alignment for a `1->1` curl whose outgoing and
 * incoming pages differ in size, preventing the wider incoming page from peeking out behind.
 */
export function computeMaskedSingleCurlFrame(
  spec: MaskedSingleCurlSpec,
  easedT: number
): MaskedSingleCurlFrameGeometry {
  const t = clamp01(Number.isFinite(easedT) ? easedT : 0);
  const slideT = computeBookCoverSlideProgress(t);
  const maskBox = lerpSlotBox(spec.fromBox, spec.toBox, slideT);
  const peelBox = spec.uncurlIncoming ? spec.toBox : spec.fromBox;
  const underBox = spec.uncurlIncoming ? spec.fromBox : spec.toBox;
  const flatOnLeft = spec.visualDirection > 0 !== spec.uncurlIncoming;
  const peelX = flatOnLeft ? maskBox.x : maskBox.x + maskBox.width - peelBox.width;
  const targetY = maskBox.y + (maskBox.height - peelBox.height) * 0.5;
  const peelY = lerpScalar(peelBox.y, targetY, slideT);

  return {
    peelRect: [peelX, peelY, peelBox.width, peelBox.height],
    peelRadii: [...peelBox.radii],
    underRect: [underBox.x, underBox.y, underBox.width, underBox.height],
    underClipBox: maskBox,
    deskFootprint: maskBox,
  };
}

function shiftSlotBoxX(box: BookCoverSlotBox, dx: number): BookCoverSlotBox {
  if (Math.abs(dx) <= 1e-6) {
    return {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      radii: [...box.radii],
    };
  }
  return {
    x: box.x + dx,
    y: box.y,
    width: box.width,
    height: box.height,
    radii: [...box.radii],
  };
}

function computeClippedSlotMask(
  slotBox: BookCoverSlotBox,
  startMask: BookCoverSlotBox,
  endMask: BookCoverSlotBox,
  easedT: number
): BookCoverSlotBox | null {
  const rawMask = computeTwoPageUnderClipBox(startMask, endMask, easedT);
  if (!rawMask) {
    return null;
  }
  const x0 = Math.max(slotBox.x, rawMask.x);
  const y0 = Math.max(slotBox.y, rawMask.y);
  const x1 = Math.min(slotBox.x + slotBox.width, rawMask.x + rawMask.width);
  const y1 = Math.min(slotBox.y + slotBox.height, rawMask.y + rawMask.height);
  const w = Math.max(0, x1 - x0);
  const h = Math.max(0, y1 - y0);
  if (
    Math.abs(x0 - slotBox.x) <= 0.5 &&
    Math.abs(y0 - slotBox.y) <= 0.5 &&
    Math.abs(w - slotBox.width) <= 0.5 &&
    Math.abs(h - slotBox.height) <= 0.5
  ) {
    return null;
  }
  return {
    x: x0,
    y: y0,
    width: w,
    height: h,
    radii: [...slotBox.radii],
  };
}

/**
 * Returns an eased clip box for an incoming under-half in a two-page curl when it exceeds
 * or shifts outside the outgoing half covering it at `t = 0`.
 */
export function computeTwoPageUnderClipBox(
  coveringBox: BookCoverSlotBox,
  underBox: BookCoverSlotBox,
  easedT: number
): BookCoverSlotBox | null {
  if (!slotBoxesDiffer(coveringBox, underBox)) {
    return null;
  }
  const slideT = computeBookCoverSlideProgress(clamp01(Number.isFinite(easedT) ? easedT : 0));
  return lerpSlotBox(coveringBox, underBox, slideT);
}

/**
 * Computes eased opening and closing masks plus aligned spine positions for a `2->2`
 * (or virtual-split wide spread) curl between spreads with different page dimensions.
 */
export function computeTwoPageSpreadCurlFrame(
  spec: TwoPageSpreadCurlSpec,
  easedT: number
): TwoPageSpreadCurlFrameGeometry {
  const t = clamp01(Number.isFinite(easedT) ? easedT : 0);
  const slideT = computeBookCoverSlideProgress(t);
  const fromSpineX = 0.5 * (spec.fromLeft.x + spec.fromLeft.width + spec.fromRight.x);
  const toSpineX = 0.5 * (spec.toLeft.x + spec.toLeft.width + spec.toRight.x);
  const spineShifts = Math.abs(toSpineX - fromSpineX) > 0.5;
  const spineX = spineShifts ? lerpScalar(fromSpineX, toSpineX, slideT) : fromSpineX;
  const fromDx = spineShifts ? spineX - fromSpineX : 0;
  const toDx = spineShifts ? spineX - toSpineX : 0;

  const sFromLeft = shiftSlotBoxX(spec.fromLeft, fromDx);
  const sFromRight = shiftSlotBoxX(spec.fromRight, fromDx);
  const sToLeft = shiftSlotBoxX(spec.toLeft, toDx);
  const sToRight = shiftSlotBoxX(spec.toRight, toDx);

  const turningRightToLeft = spec.visualDirection === 1;
  const rawFrontFrom = turningRightToLeft ? sFromRight : sFromLeft;
  const backBox = turningRightToLeft ? sToLeft : sToRight;
  const frontDiffersFromBack =
    Math.abs(rawFrontFrom.y - backBox.y) > 1 ||
    Math.abs(rawFrontFrom.width - backBox.width) > 1 ||
    Math.abs(rawFrontFrom.height - backBox.height) > 1;
  const frontW = frontDiffersFromBack
    ? Math.max(1, lerpScalar(rawFrontFrom.width, backBox.width, slideT))
    : rawFrontFrom.width;
  const frontH = frontDiffersFromBack
    ? Math.max(1, lerpScalar(rawFrontFrom.height, backBox.height, slideT))
    : rawFrontFrom.height;
  const frontY = frontDiffersFromBack
    ? lerpScalar(rawFrontFrom.y, backBox.y, slideT)
    : rawFrontFrom.y;
  const frontBox: BookCoverSlotBox = {
    x: turningRightToLeft ? spineX : spineX - frontW,
    y: frontY,
    width: frontW,
    height: frontH,
    radii: [...rawFrontFrom.radii],
  };
  const underLeftBox = turningRightToLeft ? sFromLeft : sToLeft;
  const underRightBox = turningRightToLeft ? sToRight : sFromRight;

  // Mask both halves symmetrically against the outgoing footprint at t = 0 and incoming at t = 1.
  const underLeftClipBox = computeClippedSlotMask(underLeftBox, sFromLeft, sToLeft, t);
  const underRightClipBox = computeClippedSlotMask(underRightBox, sFromRight, sToRight, t);

  const effLeft = underLeftClipBox ?? underLeftBox;
  const effRight = underRightClipBox ?? underRightBox;
  const shadowFrontBox = turningRightToLeft ? effRight : effLeft;
  const shadowBackBox = turningRightToLeft ? effLeft : effRight;
  const isUniformUnderSpread =
    effLeft.width > 0 &&
    effRight.width > 0 &&
    Math.abs(effLeft.y - effRight.y) <= 1 &&
    Math.abs(effLeft.height - effRight.height) <= 1 &&
    Math.abs(effLeft.x + effLeft.width - effRight.x) <= 1.5;

  const gutterEase = smoothstep01(0.15, 0.85, t);
  const fromHasG = spec.fromHasGutter ?? false;
  const toHasG = spec.toHasGutter ?? fromHasG;
  const fromGW = fromHasG ? Math.max(0, spec.fromGutterHalfWidthCss ?? 0) : 0;
  const toGW = toHasG ? Math.max(0, spec.toGutterHalfWidthCss ?? fromGW) : 0;
  let gutterOpacity = 0;
  let gutterHalfWidthCss = 0;
  if (fromHasG && toHasG) {
    gutterOpacity = 1;
    gutterHalfWidthCss = lerpScalar(fromGW, toGW, gutterEase);
  } else if (!fromHasG && toHasG) {
    gutterOpacity = gutterEase;
    gutterHalfWidthCss = toGW * gutterEase;
  } else if (fromHasG && !toHasG) {
    gutterOpacity = 1 - gutterEase;
    gutterHalfWidthCss = fromGW * (1 - gutterEase);
  }

  const fromOverlapTop = Math.max(sFromLeft.y, sFromRight.y);
  const fromOverlapBottom = Math.min(sFromLeft.y + sFromLeft.height, sFromRight.y + sFromRight.height);
  const toOverlapTop = Math.max(sToLeft.y, sToRight.y);
  const toOverlapBottom = Math.min(sToLeft.y + sToLeft.height, sToRight.y + sToRight.height);
  let gutterYRange: [number, number] | null = null;
  if (fromOverlapBottom > fromOverlapTop && toOverlapBottom > toOverlapTop) {
    const gTop = lerpScalar(fromOverlapTop, toOverlapTop, slideT);
    const gBottom = lerpScalar(fromOverlapBottom, toOverlapBottom, slideT);
    if (gBottom > gTop) {
      gutterYRange = [gTop, gBottom];
    }
  }

  return {
    spineX,
    frontBox,
    backBox,
    underLeftBox,
    underRightBox,
    underLeftClipBox,
    underRightClipBox,
    shadowFrontBox,
    shadowBackBox,
    isUniformUnderSpread,
    gutterHalfWidthCss,
    gutterOpacity,
    gutterYRange,
  };
}

/**
 * Smooth ease curve for book-cover horizontal centering so lifting the corner initially
 * leaves the book settled before smoothly gliding it into spread center.
 */
export function computeBookCoverSlideProgress(t: number): number {
  const s = smoothstep01(0.15, 1.0, clamp01(Number.isFinite(t) ? t : 0));
  return Math.pow(s, 1.5);
}

/**
 * Computes the opacity multiplier for a single-page curl leaf (`!isTwoPage`) so a page
 * flipping out into empty space fades out smoothly instead of vanishing abruptly at `t = 1`
 * (and fades in symmetrically from empty space during backward `uncurlIncoming` turns).
 */
export function computeSinglePageCurlFadeAlpha(
  sweepT: number,
  overhangFrac: number,
  uncurlIncoming: boolean
): number {
  const t = clamp01(Number.isFinite(sweepT) ? sweepT : 0);
  const uExit = uncurlIncoming ? 1 - t : t;
  const overhang = clamp01(Number.isFinite(overhangFrac) ? overhangFrac : 0);
  const tailFade = 1 - smoothstep01(0.72, 1.0, uExit);
  const voidProgress = smoothstep01(0.40, 0.92, uExit);
  const voidFade = 1 - smoothstep01(0.0, 1.05, overhang) * voidProgress * 0.70;
  return tailFade * voidFade;
}

/**
 * Computes per-frame centered book-opening (`1->2`) or book-closing (`2->1`) curl geometry:
 * keeps the active book footprint centered horizontally, avoids overhanging half-pages, and
 * smoothly transitions corner radii, center spine gutter, and cast shadow sides.
 */
export function computeBookCoverCurlFrame(
  spec: BookCoverCurlSpec,
  easedT: number
): BookCoverCurlFrameGeometry {
  const t = clamp01(Number.isFinite(easedT) ? easedT : 0);
  const slideT = computeBookCoverSlideProgress(t);
  const turningRightToLeft = spec.visualDirection === 1;
  const { solo, pairLeft, pairRight } = spec;
  const pairSpineX = 0.5 * (pairLeft.x + pairLeft.width + pairRight.x);

  const soloR = Math.max(0, solo.radii[0], solo.radii[1], solo.radii[2], solo.radii[3]);
  const outerLeftR0 = Math.max(0, pairLeft.radii[0]);
  const outerLeftR3 = Math.max(0, pairLeft.radii[3]);
  const outerRightR1 = Math.max(0, pairRight.radii[1]);
  const outerRightR2 = Math.max(0, pairRight.radii[2]);

  if (spec.mode === "open") {
    const spineCornerR = lerpScalar(soloR, 0, smoothstep01(0, 0.35, t));
    const gutterOpacity = spec.hasGutter ? smoothstep01(0.15, 0.85, t) : 0;
    const gutterHalfWidthCss = spec.hasGutter ? spec.gutterHalfWidthCss * gutterOpacity : 0;
    const leftW = lerpScalar(solo.width, pairLeft.width, slideT);
    const leftH = lerpScalar(solo.height, pairLeft.height, slideT);
    const leftY = lerpScalar(solo.y, pairLeft.y, slideT);
    const rightW = lerpScalar(solo.width, pairRight.width, slideT);
    const rightH = lerpScalar(solo.height, pairRight.height, slideT);
    const rightY = lerpScalar(solo.y, pairRight.y, slideT);
    const landedFrac = clamp01((t - 0.5) * 2);

    if (turningRightToLeft) {
      const spineX = lerpScalar(solo.x, pairSpineX, slideT);
      const frontRect: [number, number, number, number] = [spineX, rightY, rightW, rightH];
      const backRect: [number, number, number, number] = [spineX - leftW, leftY, leftW, leftH];
      const underRect: [number, number, number, number] = [spineX, rightY, rightW, rightH];
      const frontRadii: [number, number, number, number] = [
        spineCornerR,
        outerRightR1,
        outerRightR2,
        spineCornerR,
      ];
      const backRadii: [number, number, number, number] = [
        outerLeftR0,
        spineCornerR,
        spineCornerR,
        outerLeftR3,
      ];
      const dfX = spineX - leftW * landedFrac;
      const dfW = leftW * landedFrac + rightW;
      const dfY = lerpScalar(rightY, Math.min(leftY, rightY), landedFrac);
      const dfBottom = lerpScalar(
        rightY + rightH,
        Math.max(leftY + leftH, rightY + rightH),
        landedFrac
      );
      return {
        spineX,
        frontRect,
        backRect,
        underRect,
        frontRadii,
        backRadii,
        underRadii: [...frontRadii] as [number, number, number, number],
        underSide: "right",
        underGutterSide: spec.hasGutter && gutterOpacity > 0.005 ? "right" : null,
        gutterHalfWidthCss,
        gutterOpacity,
        shadowSides: [1, 0],
        deskFootprint: {
          x: dfX,
          y: dfY,
          width: dfW,
          height: Math.max(1, dfBottom - dfY),
          radii: [
            lerpScalar(spineCornerR, outerLeftR0, landedFrac),
            outerRightR1,
            outerRightR2,
            lerpScalar(spineCornerR, outerLeftR3, landedFrac),
          ],
        },
      };
    }

    const spineX = lerpScalar(solo.x + solo.width, pairSpineX, slideT);
    const frontRect: [number, number, number, number] = [spineX - leftW, leftY, leftW, leftH];
    const backRect: [number, number, number, number] = [spineX, rightY, rightW, rightH];
    const underRect: [number, number, number, number] = [spineX - leftW, leftY, leftW, leftH];
    const frontRadii: [number, number, number, number] = [
      outerLeftR0,
      spineCornerR,
      spineCornerR,
      outerLeftR3,
    ];
    const backRadii: [number, number, number, number] = [
      spineCornerR,
      outerRightR1,
      outerRightR2,
      spineCornerR,
    ];
    const dfX = spineX - leftW;
    const dfW = leftW + rightW * landedFrac;
    const dfY = lerpScalar(leftY, Math.min(leftY, rightY), landedFrac);
    const dfBottom = lerpScalar(
      leftY + leftH,
      Math.max(leftY + leftH, rightY + rightH),
      landedFrac
    );
    return {
      spineX,
      frontRect,
      backRect,
      underRect,
      frontRadii,
      backRadii,
      underRadii: [...frontRadii] as [number, number, number, number],
      underSide: "left",
      underGutterSide: spec.hasGutter && gutterOpacity > 0.005 ? "left" : null,
      gutterHalfWidthCss,
      gutterOpacity,
      shadowSides: [1, 0],
      deskFootprint: {
        x: dfX,
        y: dfY,
        width: dfW,
        height: Math.max(1, dfBottom - dfY),
        radii: [
          outerLeftR0,
          lerpScalar(spineCornerR, outerRightR1, landedFrac),
          lerpScalar(spineCornerR, outerRightR2, landedFrac),
          outerLeftR3,
        ],
      },
    };
  }

  const spineCornerR = lerpScalar(0, soloR, smoothstep01(0.65, 1.0, t));
  const gutterOpacity = spec.hasGutter ? 1 - smoothstep01(0.15, 0.85, t) : 0;
  const gutterHalfWidthCss = spec.hasGutter ? spec.gutterHalfWidthCss * gutterOpacity : 0;
  const leftW = lerpScalar(pairLeft.width, solo.width, slideT);
  const leftH = lerpScalar(pairLeft.height, solo.height, slideT);
  const leftY = lerpScalar(pairLeft.y, solo.y, slideT);
  const rightW = lerpScalar(pairRight.width, solo.width, slideT);
  const rightH = lerpScalar(pairRight.height, solo.height, slideT);
  const rightY = lerpScalar(pairRight.y, solo.y, slideT);
  const remainFrac = clamp01(1 - t * 2);

  if (turningRightToLeft) {
    const spineX = lerpScalar(pairSpineX, solo.x + solo.width, slideT);
    const frontRect: [number, number, number, number] = [spineX, rightY, rightW, rightH];
    const backRect: [number, number, number, number] = [spineX - leftW, leftY, leftW, leftH];
    const underRect: [number, number, number, number] = [spineX - leftW, leftY, leftW, leftH];
    const frontRadii: [number, number, number, number] = [
      spineCornerR,
      outerRightR1,
      outerRightR2,
      spineCornerR,
    ];
    const backRadii: [number, number, number, number] = [
      outerLeftR0,
      spineCornerR,
      spineCornerR,
      outerLeftR3,
    ];
    const dfX = spineX - leftW;
    const dfW = leftW + rightW * remainFrac;
    const dfY = lerpScalar(leftY, Math.min(leftY, rightY), remainFrac);
    const dfBottom = lerpScalar(
      leftY + leftH,
      Math.max(leftY + leftH, rightY + rightH),
      remainFrac
    );
    return {
      spineX,
      frontRect,
      backRect,
      underRect,
      frontRadii,
      backRadii,
      underRadii: [...backRadii] as [number, number, number, number],
      underSide: "left",
      underGutterSide: spec.hasGutter && gutterOpacity > 0.005 ? "left" : null,
      gutterHalfWidthCss,
      gutterOpacity,
      shadowSides: [0, 1],
      deskFootprint: {
        x: dfX,
        y: dfY,
        width: dfW,
        height: Math.max(1, dfBottom - dfY),
        radii: [
          outerLeftR0,
          lerpScalar(spineCornerR, outerRightR1, remainFrac),
          lerpScalar(spineCornerR, outerRightR2, remainFrac),
          outerLeftR3,
        ],
      },
    };
  }

  const spineX = lerpScalar(pairSpineX, solo.x, slideT);
  const frontRect: [number, number, number, number] = [spineX - leftW, leftY, leftW, leftH];
  const backRect: [number, number, number, number] = [spineX, rightY, rightW, rightH];
  const underRect: [number, number, number, number] = [spineX, rightY, rightW, rightH];
  const frontRadii: [number, number, number, number] = [
    outerLeftR0,
    spineCornerR,
    spineCornerR,
    outerLeftR3,
  ];
  const backRadii: [number, number, number, number] = [
    spineCornerR,
    outerRightR1,
    outerRightR2,
    spineCornerR,
  ];
  const dfX = spineX - leftW * remainFrac;
  const dfW = leftW * remainFrac + rightW;
  const dfY = lerpScalar(rightY, Math.min(leftY, rightY), remainFrac);
  const dfBottom = lerpScalar(
    rightY + rightH,
    Math.max(leftY + leftH, rightY + rightH),
    remainFrac
  );
  return {
    spineX,
    frontRect,
    backRect,
    underRect,
    frontRadii,
    backRadii,
    underRadii: [...backRadii] as [number, number, number, number],
    underSide: "right",
    underGutterSide: spec.hasGutter && gutterOpacity > 0.005 ? "right" : null,
    gutterHalfWidthCss,
    gutterOpacity,
    shadowSides: [0, 1],
    deskFootprint: {
      x: dfX,
      y: dfY,
      width: dfW,
      height: Math.max(1, dfBottom - dfY),
      radii: [
        lerpScalar(spineCornerR, outerLeftR0, remainFrac),
        outerRightR1,
        outerRightR2,
        lerpScalar(spineCornerR, outerLeftR3, remainFrac),
      ],
    },
  };
}

export interface PaperCurlDragTargetInput {
  dx: number;
  dy?: number;
  pointerYFraction: number;
  grabYFraction?: number;
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  isTwoPage: boolean;
  frontX: number;
  frontY: number;
  frontW: number;
  frontH: number;
  backX: number;
  backY: number;
  backW: number;
  backH: number;
  spineX: number;
  bookCoverCurl?: BookCoverCurlSpec;
  maskedSingleCurl?: MaskedSingleCurlSpec;
  twoPageSpreadCurl?: TwoPageSpreadCurlSpec;
}

export interface PaperCurlDragTargetResult {
  meshProgress: number;
  visualProgress: number;
  meshProgressPerForwardPx: number;
  tiltTan: number;
  coneStrength: number;
}

/**
 * Solves curl parameter `t in [0, 1]`, diagonal crease angle `tiltTan`, and cone flare `coneStrength`
 * so the grabbed page corner tracks the pointer's 2D `(dx, dy)` displacement without jump or skew.
 */
export function solvePaperCurlDragTarget(
  input: PaperCurlDragTargetInput
): PaperCurlDragTargetResult {
  const coverSpec = input.bookCoverCurl;
  const maskedSpec = !coverSpec ? input.maskedSingleCurl : undefined;
  const spreadSpec = !coverSpec && !maskedSpec ? input.twoPageSpreadCurl : undefined;
  const effectiveTwoPage = coverSpec || spreadSpec ? true : input.isTwoPage;
  const uncurlIncoming = !effectiveTwoPage && input.turnDirection < 0;
  const rawGrab =
    typeof input.grabYFraction === "number" && Number.isFinite(input.grabYFraction)
      ? input.grabYFraction
      : Number.isFinite(input.pointerYFraction)
        ? input.pointerYFraction
        : 0.5;
  const grabY = clampRange(rawGrab, 0.04, 0.96);
  const frontW = Math.max(1, Number.isFinite(input.frontW) ? input.frontW : 1);
  const frontH = Math.max(1, Number.isFinite(input.frontH) ? input.frontH : 1);
  const backW = Math.max(1, Number.isFinite(input.backW) ? input.backW : 1);
  const backH = Math.max(1, Number.isFinite(input.backH) ? input.backH : 1);

  const coverGeom0 = coverSpec ? computeBookCoverCurlFrame(coverSpec, 0) : null;
  const coverGeom1 = coverSpec ? computeBookCoverCurlFrame(coverSpec, 1) : null;
  const maskedGeom0 = maskedSpec ? computeMaskedSingleCurlFrame(maskedSpec, 0) : null;
  const maskedGeom1 = maskedSpec ? computeMaskedSingleCurlFrame(maskedSpec, 1) : null;
  const spreadGeom0 = spreadSpec ? computeTwoPageSpreadCurlFrame(spreadSpec, 0) : null;
  const spreadGeom1 = spreadSpec ? computeTwoPageSpreadCurlFrame(spreadSpec, 1) : null;

  const startEdgeX = coverGeom0
    ? input.visualDirection > 0
      ? coverGeom0.frontRect[0] + coverGeom0.frontRect[2]
      : coverGeom0.frontRect[0]
    : maskedGeom0
      ? input.visualDirection > 0
        ? maskedGeom0.peelRect[0] + maskedGeom0.peelRect[2]
        : maskedGeom0.peelRect[0]
      : spreadGeom0
        ? input.visualDirection > 0
          ? spreadGeom0.frontBox.x + spreadGeom0.frontBox.width
          : spreadGeom0.frontBox.x
        : input.visualDirection > 0
          ? input.frontX + frontW
          : input.frontX;
  const startEdgeY = coverGeom0
    ? coverGeom0.frontRect[1] + grabY * coverGeom0.frontRect[3]
    : maskedGeom0
      ? maskedGeom0.peelRect[1] + grabY * maskedGeom0.peelRect[3]
      : spreadGeom0
        ? spreadGeom0.frontBox.y + grabY * spreadGeom0.frontBox.height
        : input.frontY + grabY * frontH;
  const endEdgeX = coverGeom1
    ? input.visualDirection > 0
      ? coverGeom1.backRect[0]
      : coverGeom1.backRect[0] + coverGeom1.backRect[2]
    : maskedGeom1
      ? uncurlIncoming
        ? input.visualDirection > 0
          ? maskedGeom1.peelRect[0]
          : maskedGeom1.peelRect[0] + maskedGeom1.peelRect[2]
        : input.visualDirection > 0
          ? maskedGeom1.peelRect[0] - maskedGeom1.peelRect[2]
          : maskedGeom1.peelRect[0] + 2 * maskedGeom1.peelRect[2]
      : spreadGeom1
        ? input.visualDirection > 0
          ? spreadGeom1.backBox.x
          : spreadGeom1.backBox.x + spreadGeom1.backBox.width
        : effectiveTwoPage
          ? input.visualDirection > 0
            ? input.backX
            : input.backX + backW
          : uncurlIncoming
            ? input.visualDirection > 0
              ? input.frontX
              : input.frontX + frontW
            : input.visualDirection > 0
              ? input.frontX - frontW
              : input.frontX + 2 * frontW;

  const visualSpanPx =
    coverGeom0 && coverGeom1
      ? Math.max(160, Math.abs(endEdgeX - startEdgeX))
      : maskedGeom0 && maskedGeom1
        ? Math.max(160, Math.abs(endEdgeX - startEdgeX))
        : spreadGeom0 && spreadGeom1
          ? Math.max(160, Math.abs(endEdgeX - startEdgeX))
          : Math.max(160, effectiveTwoPage ? frontW + backW : frontW);
  const forwardPx = Math.max(0, -input.visualDirection * (Number.isFinite(input.dx) ? input.dx : 0));
  const visualProgress = clamp01(forwardPx / visualSpanPx);
  const dy = typeof input.dy === "number" && Number.isFinite(input.dy) ? input.dy : 0;
  const baseTilt =
    forwardPx <= 0
      ? 0
      : clampRange(-dy / Math.max(48, forwardPx), -PAPER_CURL_MAX_TILT_TAN, PAPER_CURL_MAX_TILT_TAN);
  const coneStrength = forwardPx <= 0 ? 0 : computePaperCurlConeStrength(baseTilt, grabY);
  const totalDelta = Math.max(1, -input.visualDirection * (endEdgeX - startEdgeX));

  const evalTrackedPoint = (t: number, tiltTan: number): { screenX: number; screenY: number } => {
    if (t <= 0) {
      return { screenX: startEdgeX, screenY: startEdgeY };
    }
    if (t >= 1) {
      return { screenX: endEdgeX, screenY: startEdgeY };
    }

    if (coverSpec) {
      const geom = computeBookCoverCurlFrame(coverSpec, t);
      const curFrontW = Math.max(1, geom.frontRect[2]);
      const curFrontH = Math.max(1, geom.frontRect[3]);
      const cyl = computeCurlCylinderState({
        easedT: t,
        visualDirection: input.visualDirection,
        turnDirection: input.turnDirection,
        isTwoPage: true,
        width: curFrontW,
        height: curFrontH,
        pointerYFraction: grabY,
      });
      return computePaperCurlMeshPoint({
        u: 1,
        v: grabY,
        frontX: geom.frontRect[0],
        frontY: geom.frontRect[1],
        frontW: curFrontW,
        frontH: curFrontH,
        backX: geom.backRect[0],
        backY: geom.backRect[1],
        backW: Math.max(1, geom.backRect[2]),
        backH: Math.max(1, geom.backRect[3]),
        spineX: geom.spineX,
        easedT: t,
        radius: cyl.radius,
        tiltTan,
        coneStrength,
        visualDirection: input.visualDirection,
        isTwoPage: true,
        uncurlIncoming: false,
      });
    }

    if (maskedSpec) {
      const mg = computeMaskedSingleCurlFrame(maskedSpec, t);
      const peelX = mg.peelRect[0];
      const peelY = mg.peelRect[1];
      const peelW = Math.max(1, mg.peelRect[2]);
      const peelH = Math.max(1, mg.peelRect[3]);
      const flatOnLeft = input.visualDirection > 0 !== uncurlIncoming;
      const anchorX = flatOnLeft ? peelX : peelX + peelW;
      const cyl = computeCurlCylinderState({
        easedT: t,
        visualDirection: input.visualDirection,
        turnDirection: input.turnDirection,
        isTwoPage: false,
        width: peelW,
        height: peelH,
        pointerYFraction: grabY,
      });
      if (uncurlIncoming) {
        const { axisS0, effTan } = computePaperCurlCreaseParams(
          t,
          tiltTan,
          peelW,
          peelH,
          true
        );
        const nxL = Math.cos(Math.atan(effTan));
        const yRel = (grabY - 0.5) * peelH;
        const sPhi = computePaperCurlConeSinPhi(coneStrength, cyl.radius, peelH);
        const rLocal = Math.max(0.5, cyl.radius + sPhi * (yRel * nxL));
        const uCrest = clamp01(
          (axisS0 + (PAPER_CURL_PI * 0.5 * rLocal) / Math.max(0.2, nxL) - yRel * effTan) / peelW
        );
        return computePaperCurlMeshPoint({
          u: uCrest,
          v: grabY,
          frontX: peelX,
          frontY: peelY,
          frontW: peelW,
          frontH: peelH,
          backX: peelX,
          backY: peelY,
          backW: peelW,
          backH: peelH,
          spineX: anchorX,
          easedT: t,
          radius: cyl.radius,
          tiltTan,
          coneStrength,
          visualDirection: input.visualDirection,
          isTwoPage: false,
          uncurlIncoming: true,
        });
      }
      return computePaperCurlMeshPoint({
        u: 1,
        v: grabY,
        frontX: peelX,
        frontY: peelY,
        frontW: peelW,
        frontH: peelH,
        backX: peelX,
        backY: peelY,
        backW: peelW,
        backH: peelH,
        spineX: anchorX,
        easedT: t,
        radius: cyl.radius,
        tiltTan,
        coneStrength,
        visualDirection: input.visualDirection,
        isTwoPage: false,
        uncurlIncoming: false,
      });
    }

    if (spreadSpec) {
      const sg = computeTwoPageSpreadCurlFrame(spreadSpec, t);
      const curFrontW = Math.max(1, sg.frontBox.width);
      const curFrontH = Math.max(1, sg.frontBox.height);
      const cyl = computeCurlCylinderState({
        easedT: t,
        visualDirection: input.visualDirection,
        turnDirection: input.turnDirection,
        isTwoPage: true,
        width: curFrontW,
        height: curFrontH,
        pointerYFraction: grabY,
      });
      return computePaperCurlMeshPoint({
        u: 1,
        v: grabY,
        frontX: sg.frontBox.x,
        frontY: sg.frontBox.y,
        frontW: curFrontW,
        frontH: curFrontH,
        backX: sg.backBox.x,
        backY: sg.backBox.y,
        backW: Math.max(1, sg.backBox.width),
        backH: Math.max(1, sg.backBox.height),
        spineX: sg.spineX,
        easedT: t,
        radius: cyl.radius,
        tiltTan,
        coneStrength,
        visualDirection: input.visualDirection,
        isTwoPage: true,
        uncurlIncoming: false,
      });
    }

    const cyl = computeCurlCylinderState({
      easedT: t,
      visualDirection: input.visualDirection,
      turnDirection: input.turnDirection,
      isTwoPage: effectiveTwoPage,
      width: frontW,
      height: frontH,
      pointerYFraction: grabY,
    });

    if (uncurlIncoming) {
      const { axisS0, effTan } = computePaperCurlCreaseParams(
        t,
        tiltTan,
        frontW,
        frontH,
        true
      );
      const nxL = Math.cos(Math.atan(effTan));
      const yRel = (grabY - 0.5) * frontH;
      const sPhi = computePaperCurlConeSinPhi(coneStrength, cyl.radius, frontH);
      const rLocal = Math.max(0.5, cyl.radius + sPhi * (yRel * nxL));
      const uCrest = clamp01(
        (axisS0 + (PAPER_CURL_PI * 0.5 * rLocal) / Math.max(0.2, nxL) - yRel * effTan) / frontW
      );
      return computePaperCurlMeshPoint({
        u: uCrest,
        v: grabY,
        frontX: input.frontX,
        frontY: input.frontY,
        frontW,
        frontH,
        backX: input.backX,
        backY: input.backY,
        backW,
        backH,
        spineX: input.spineX,
        easedT: t,
        radius: cyl.radius,
        tiltTan,
        coneStrength,
        visualDirection: input.visualDirection,
        isTwoPage: false,
        uncurlIncoming: true,
      });
    }

    return computePaperCurlMeshPoint({
      u: 1,
      v: grabY,
      frontX: input.frontX,
      frontY: input.frontY,
      frontW,
      frontH,
      backX: input.backX,
      backY: input.backY,
      backW,
      backH,
      spineX: input.spineX,
      easedT: t,
      radius: cyl.radius,
      tiltTan,
      coneStrength,
      visualDirection: input.visualDirection,
      isTwoPage: effectiveTwoPage,
      uncurlIncoming: false,
    });
  };

  const solveAtForwardPx = (fwdPx: number, tiltTan: number): { t: number; pt: { screenX: number; screenY: number } } => {
    if (fwdPx <= 0) return { t: 0, pt: { screenX: startEdgeX, screenY: startEdgeY } };
    if (fwdPx >= totalDelta) return { t: 1, pt: { screenX: endEdgeX, screenY: startEdgeY } };
    const targetX = startEdgeX - input.visualDirection * fwdPx;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 20; i += 1) {
      const mid = (lo + hi) * 0.5;
      const x = evalTrackedPoint(mid, tiltTan).screenX;
      if (-input.visualDirection * (x - targetX) < 0) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const t = (lo + hi) * 0.5;
    return { t, pt: evalTrackedPoint(t, tiltTan) };
  };

  let tiltTan = baseTilt;
  let solved = solveAtForwardPx(forwardPx, tiltTan);
  if (!uncurlIncoming && forwardPx > 8 && solved.t > 0.005 && solved.t < 0.99) {
    const targetY = startEdgeY + dy;
    for (let iter = 0; iter < 3; iter += 1) {
      const errY = solved.pt.screenY - targetY;
      if (Math.abs(errY) < 1.0) break;
      const nextTilt = clampRange(
        tiltTan + errY / Math.max(90, forwardPx),
        -PAPER_CURL_MAX_TILT_TAN,
        PAPER_CURL_MAX_TILT_TAN
      );
      if (Math.abs(nextTilt - tiltTan) < 1e-4) break;
      tiltTan = nextTilt;
      solved = solveAtForwardPx(forwardPx, tiltTan);
    }
  }

  const meshProgress = solved.t;
  const fwdLo = Math.max(0, forwardPx - 8);
  const fwdHi = Math.min(totalDelta, forwardPx + 8);
  const meshProgressPerForwardPx = Math.max(
    0,
    (solveAtForwardPx(fwdHi, tiltTan).t - solveAtForwardPx(fwdLo, tiltTan).t) /
      Math.max(1, fwdHi - fwdLo)
  );

  return {
    meshProgress,
    visualProgress,
    meshProgressPerForwardPx,
    tiltTan,
    coneStrength,
  };
}

const CURL_FLAT_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;

uniform vec2 uCanvasSize;
uniform vec4 uQuadRect;
uniform vec4 uUvRect;

out vec2 vDevPos;
out vec2 vUv;

void main() {
  vec2 devPos = uQuadRect.xy + aPos * uQuadRect.zw;
  vec2 ndc = vec2(
    (devPos.x / uCanvasSize.x) * 2.0 - 1.0,
    1.0 - (devPos.y / uCanvasSize.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  vDevPos = devPos;
  vUv = uUvRect.xy + aPos * uUvRect.zw;
}
`;

const CURL_FLAT_FS = `#version 300 es
precision highp float;

in vec2 vDevPos;
in vec2 vUv;

uniform sampler2D uTex;
uniform vec4 uClipRect;
uniform vec4 uRadii;
uniform vec4 uUvSubRect;
uniform vec3 uBgColor;

out vec4 fragColor;

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float computeCornerCoverage(vec2 pos, vec4 rect, vec4 radii) {
  vec2 halfSize = max(vec2(0.0), 0.5 * rect.zw);
  vec2 center = rect.xy + halfSize;
  vec2 p = pos - center;
  float rawRadius = selectCornerRadius(p, radii);
  if (rawRadius <= 0.0) {
    return 1.0;
  }
  float r = min(rawRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  return 1.0 - smoothstep(-0.5, 0.5, d);
}

void main() {
  float cov = computeCornerCoverage(vDevPos, uClipRect, uRadii);
  if (cov <= 0.0) discard;
  vec2 texUv = uUvSubRect.xy + vUv * uUvSubRect.zw;
  if (texUv.x < 0.0 || texUv.x > 1.0 || texUv.y < 0.0 || texUv.y > 1.0) {
    fragColor = vec4(uBgColor, 1.0) * cov;
    return;
  }
  vec4 texel = texture(uTex, texUv);
  vec3 rgb = mix(uBgColor, texel.rgb, texel.a);
  fragColor = vec4(rgb, 1.0) * cov;
}
`;

const CURL_GUTTER_FS = `#version 300 es
precision highp float;

in vec2 vUv;

// Sign selects side (+ left page, - right page); magnitude scales opacity in [0, 1].
uniform float uSeamSide;

out vec4 fragColor;

void main() {
  float t = (uSeamSide >= 0.0) ? vUv.x : (1.0 - vUv.x);
  float opacity = clamp(abs(uSeamSide), 0.0, 1.0);
  t = clamp(t, 0.0, 1.0);
  float a = 0.0;
  if (t <= 0.45) {
    a = mix(0.0, 0.015, t / 0.45);
  } else if (t <= 0.82) {
    a = mix(0.015, 0.05, (t - 0.45) / 0.37);
  } else {
    a = mix(0.05, 0.10, (t - 0.82) / 0.18);
  }
  fragColor = vec4(0.0, 0.0, 0.0, a * opacity);
}
`;

const CURL_DROP_SHADOW_FS = `#version 300 es
precision highp float;

in vec2 vDevPos;
in vec2 vUv;

uniform vec4 uBoxRect;
uniform vec4 uRadii;
uniform float uSigma;
uniform float uMaxAlpha;

out vec4 fragColor;

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float sdRoundedBox(vec2 pos, vec4 rect, vec4 radii, float extraCornerRadius) {
  vec2 halfSize = max(vec2(0.0), 0.5 * rect.zw);
  vec2 center = rect.xy + halfSize;
  vec2 p = pos - center;
  float baseRadius = selectCornerRadius(p, radii);
  float r = min(baseRadius + extraCornerRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float gaussianShadowCoverage(float d, float sigma) {
  float x = -d / max(0.001, sigma * 1.41421356);
  float s = sign(x);
  float ax = abs(x);
  float t = 1.0 / (1.0 + 0.3275911 * ax);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-ax * ax);
  return clamp(0.5 + 0.5 * s * y, 0.0, 1.0);
}

void main() {
  float sigma = max(0.5, uSigma);
  float d = sdRoundedBox(vDevPos, uBoxRect, uRadii, 0.45 * sigma);
  float outerFade = 1.0 - smoothstep(2.4 * sigma, 3.0 * sigma, d);
  if (outerFade <= 0.0) {
    discard;
  }
  float alpha = uMaxAlpha * gaussianShadowCoverage(d, sigma) * outerFade;
  fragColor = vec4(0.0, 0.0, 0.0, alpha);
}
`;

// Shared C-infinity smooth Gaussian under-flap shadow evaluated from exact 2D distance to the folded Zone 3 sheet.
const CURL_UNDER_FLAP_SHADOW_GLSL = `
float curlGaussianCoverage(float d, float sigma) {
  float x = -d / max(0.001, sigma * 1.41421356);
  float s = sign(x);
  float ax = abs(x);
  float t = 1.0 / (1.0 + 0.3275911 * ax);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-ax * ax);
  return clamp(0.5 + 0.5 * s * y, 0.0, 1.0);
}

float computeUnderFlapShadowAlpha(
  float nCoord,
  float tCoord,
  float frontW,
  float frontH,
  float axisS0,
  float nxL,
  float nyL,
  float r0,
  float sPhi,
  float shadowAlpha
) {
  if (r0 <= 0.001 || shadowAlpha <= 0.001) {
    return 0.0;
  }
  float rLocal = max(2.0, r0 + sPhi * tCoord);
  float nClamped = min(nCoord, rLocal * 1.1);
  float nFlatOver;
  float tFlatOver;
  if (abs(sPhi) < 0.003) {
    nFlatOver = 3.14159265 * r0 - nClamped;
    tFlatOver = tCoord;
  } else {
    float signS = (sPhi >= 0.0) ? 1.0 : -1.0;
    float absS = abs(sPhi);
    float cPhi = sqrt(max(0.0, 1.0 - sPhi * sPhi));
    float cos2 = max(0.05, cPhi * cPhi - sPhi * sPhi);
    float coneDistL = r0 / max(1e-5, absS);
    float tC = signS * tCoord;
    float uApex = coneDistL + tC;
    if (uApex <= 0.001) {
      return 0.0;
    }
    float alongTop = uApex / cos2;
    float negN = -nClamped;
    float rho = length(vec2(alongTop, negN));
    float th = 3.14159265 * absS + atan(negN, alongTop);
    float dAlong = alongTop - coneDistL;
    float rhoMinusL = (2.0 * coneDistL * dAlong + dAlong * dAlong + negN * negN) / max(1e-4, rho + coneDistL);
    float sinHalf = sin(0.5 * th);
    nFlatOver = rho * sin(th);
    tFlatOver = signS * (rhoMinusL * cos(th) - 2.0 * coneDistL * sinHalf * sinHalf);
  }
  float sOver = axisS0 + nFlatOver * nxL - tFlatOver * nyL;
  float yOver = nFlatOver * nyL + tFlatOver * nxL;
  float halfW = 0.5 * frontW;
  float halfH = 0.5 * frontH;
  vec2 q = abs(vec2(sOver - halfW, yOver)) - vec2(halfW, halfH);
  float sdFlap = min(max(q.x, q.y), 0.0) + length(max(q, 0.0));
  float sigma = max(10.0, rLocal * 0.6 + 4.0);
  return shadowAlpha * curlGaussianCoverage(sdFlap, sigma);
}
`;

const CURL_SHADOW_FS = `#version 300 es
precision highp float;

in vec2 vDevPos;

uniform vec4 uFrontRect;
uniform vec4 uBackRect;
uniform vec4 uFrontRadii;
uniform vec4 uBackRadii;
uniform vec4 uShadowFrontClipRect;
uniform vec4 uShadowBackClipRect;
uniform vec4 uShadowFrontClipRadii;
uniform vec4 uShadowBackClipRadii;
uniform float uSpineX;
uniform float uRadius;
uniform float uTiltTan;
uniform float uConeStrength;
uniform float uVisualDir;
uniform float uIsTwoPage;
uniform float uUncurlIncoming;
uniform float uSweepT;
uniform float uShadowAlpha;
uniform vec2 uShadowSides;

out vec4 fragColor;

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float computeCornerCoverage(vec2 pos, vec4 rect, vec4 radii) {
  vec2 halfSize = max(vec2(0.0), 0.5 * rect.zw);
  vec2 center = rect.xy + halfSize;
  vec2 p = pos - center;
  float rawRadius = selectCornerRadius(p, radii);
  if (rawRadius <= 0.0) {
    return 1.0;
  }
  float r = min(rawRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  return 1.0 - smoothstep(-0.5, 0.5, d);
}

${CURL_UNDER_FLAP_SHADOW_GLSL}

void computeShadowCreaseParams(
  float t,
  float tiltTan,
  float frontW,
  float frontH,
  bool uncurl,
  out float axisS0,
  out float effTan
) {
  float p = uncurl ? t : (1.0 - t);
  if (!uncurl) {
    float maxAllowed = min(0.78, (1.92 * p * frontW) / max(1.0, frontH * (1.0 - 0.96 * p)));
    effTan = (maxAllowed > 0.0) ? clamp(tiltTan, -maxAllowed, maxAllowed) : 0.0;
    axisS0 = p * (frontW + 0.5 * frontH * abs(effTan));
  } else {
    float distToRest = max(0.0, 1.0 - p);
    float maxAllowed = min(0.78, (1.92 * distToRest * frontW) / frontH);
    effTan = (maxAllowed > 0.0) ? clamp(tiltTan, -maxAllowed, maxAllowed) : 0.0;
    axisS0 = p * frontW;
  }
}

void main() {
  if (uShadowAlpha <= 0.001) discard;
  float frontW = max(1.0, uFrontRect.z);
  float frontH = max(1.0, uFrontRect.w);
  float sy = vDevPos.y - (uFrontRect.y + 0.5 * frontH);
  float r = max(0.0, uRadius);
  float t = clamp(uSweepT, 0.0, 1.0);
  if (t <= 0.0001 || t >= 0.9999 || r <= 0.001) discard;

  bool uncurl = (uUncurlIncoming > 0.5) && (uIsTwoPage <= 0.5);
  float axisS0;
  float effTan;
  computeShadowCreaseParams(t, uTiltTan, frontW, frontH, uncurl, axisS0, effTan);
  float alpha = atan(effTan);
  float nxL = cos(alpha);
  float nyL = sin(alpha);

  float maxSinPhi = min(0.22, (0.68 * r) / max(1.0, 0.55 * frontH));
  float sPhi = (abs(uConeStrength) < 0.0001) ? 0.0 : clamp(uConeStrength, -1.0, 1.0) * maxSinPhi;

  if (uIsTwoPage > 0.5) {
    bool turningRightToLeft = (uVisualDir > 0.0);
    float sx = turningRightToLeft ? (vDevPos.x - uSpineX) : (uSpineX - vDevPos.x);
    float dShadow = (sx - axisS0) * nxL + sy * nyL;
    float tShadow = -(sx - axisS0) * nyL + sy * nxL;
    float rLocal = max(2.0, r + sPhi * tShadow);

    bool inFront =
      uShadowSides.x > 0.5 &&
      uShadowFrontClipRect.z > 0.0 &&
      uShadowFrontClipRect.w > 0.0 &&
      vDevPos.x >= uShadowFrontClipRect.x &&
      vDevPos.x <= uShadowFrontClipRect.x + uShadowFrontClipRect.z &&
      vDevPos.y >= uShadowFrontClipRect.y &&
      vDevPos.y <= uShadowFrontClipRect.y + uShadowFrontClipRect.w &&
      sx >= 0.0;
    bool inBack =
      uShadowSides.y > 0.5 &&
      uShadowBackClipRect.z > 0.0 &&
      uShadowBackClipRect.w > 0.0 &&
      vDevPos.x >= uShadowBackClipRect.x &&
      vDevPos.x <= uShadowBackClipRect.x + uShadowBackClipRect.z &&
      vDevPos.y >= uShadowBackClipRect.y &&
      vDevPos.y <= uShadowBackClipRect.y + uShadowBackClipRect.w &&
      sx < 0.0;
    if (!inFront && !inBack) discard;

    float cov = inFront
      ? computeCornerCoverage(vDevPos, uShadowFrontClipRect, uShadowFrontClipRadii)
      : computeCornerCoverage(vDevPos, uShadowBackClipRect, uShadowBackClipRadii);
    if (cov <= 0.0) discard;

    // Shadow widens naturally beneath the flared side of the 3D cone.
    float shadow = 0.0;
    if (inFront && dShadow > 0.0) {
      float dist = max(0.0, dShadow - rLocal * 0.45);
      shadow = uShadowAlpha * exp(-dist / max(16.0, rLocal * 1.9 + 18.0));
    } else if (inBack) {
      shadow = computeUnderFlapShadowAlpha(
        dShadow,
        tShadow,
        frontW,
        frontH,
        axisS0,
        nxL,
        nyL,
        r,
        sPhi,
        uShadowAlpha
      );
    }
    if (shadow <= 0.002) discard;
    fragColor = vec4(0.0, 0.0, 0.0, shadow * cov);
    return;
  }

  if (
    uShadowFrontClipRect.z <= 0.0 ||
    uShadowFrontClipRect.w <= 0.0 ||
    vDevPos.x < uShadowFrontClipRect.x ||
    vDevPos.x > uShadowFrontClipRect.x + uShadowFrontClipRect.z ||
    vDevPos.y < uShadowFrontClipRect.y ||
    vDevPos.y > uShadowFrontClipRect.y + uShadowFrontClipRect.w
  ) {
    discard;
  }
  float cov = computeCornerCoverage(vDevPos, uShadowFrontClipRect, uShadowFrontClipRadii);
  if (cov <= 0.0) discard;

  bool flatOnLeft = (uVisualDir > 0.0) != uncurl;
  float px = vDevPos.x - uFrontRect.x;
  float sx = flatOnLeft ? px : (frontW - px);
  float dShadow = (sx - axisS0) * nxL + sy * nyL;
  if (dShadow <= 0.0) discard;
  float tShadow = -(sx - axisS0) * nyL + sy * nxL;
  float rLocal = max(2.0, r + sPhi * tShadow);

  float uExitShadow = uncurl ? (1.0 - t) : t;
  float shadowTailFade = 1.0 - smoothstep(0.72, 1.0, uExitShadow);
  float dist = max(0.0, dShadow - rLocal * 0.45);
  float shadow = uShadowAlpha * shadowTailFade * exp(-dist / max(16.0, rLocal * 2.0 + 18.0));
  if (shadow <= 0.002) discard;
  fragColor = vec4(0.0, 0.0, 0.0, shadow * cov);
}
`;

const CURL_CONE_FS = `#version 300 es
precision highp float;

in vec2 vDevPos;

uniform sampler2D uFrontTex;
uniform sampler2D uBackTex;
uniform vec4 uFrontRect;
uniform vec4 uBackRect;
uniform vec4 uFrontRadii;
uniform vec4 uBackRadii;
uniform vec4 uFrontUvRect;
uniform vec4 uBackUvRect;
uniform vec3 uFrontBgColor;
uniform vec3 uBackBgColor;
uniform float uSpineX;
uniform float uRadius;
uniform float uTiltTan;
uniform float uConeStrength;
uniform float uVisualDir;
uniform float uIsTwoPage;
uniform float uUncurlIncoming;
uniform float uSweepT;
uniform float uShadowAlpha;
uniform vec3 uPaperBackColor;
uniform float uGutterHalfWidth;
uniform float uGutterOpacity;
uniform vec2 uGutterYRange;

out vec4 fragColor;

const float PI = 3.14159265;

${CURL_UNDER_FLAP_SHADOW_GLSL}

float selectCornerRadius(vec2 p, vec4 radii) {
  vec2 topBottom = (p.x >= 0.0) ? radii.yz : radii.xw;
  return (p.y < 0.0) ? topBottom.x : topBottom.y;
}

float computeLocalPageEdgeCoverage(vec2 uv, vec2 size, vec4 radii, float aa) {
  vec2 halfSize = max(vec2(1.0), 0.5 * size);
  vec2 pos = uv * size;
  vec2 p = pos - halfSize;
  float rawRadius = selectCornerRadius(p, radii);
  if (rawRadius <= 0.0) {
    vec2 edge = min(pos, size - pos);
    float dBox = -min(edge.x, edge.y);
    return 1.0 - smoothstep(-0.5 * aa, 0.5 * aa, dBox);
  }
  float r = min(rawRadius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + r;
  float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  return 1.0 - smoothstep(-0.5 * aa, 0.5 * aa, d);
}

vec3 samplePaperFace(
  sampler2D tex,
  vec2 pageUv,
  vec4 subRect,
  vec3 bgColor,
  vec2 activeSize,
  float rayK
) {
  vec2 texUv = subRect.xy + pageUv * subRect.zw;
  if (texUv.x < 0.0 || texUv.x > 1.0 || texUv.y < 0.0 || texUv.y > 1.0) {
    return bgColor;
  }
  vec2 invSize = rayK / max(vec2(1.0), activeSize);
  vec2 ddx = vec2(invSize.x * abs(subRect.z), 0.0);
  vec2 ddy = vec2(0.0, invSize.y * abs(subRect.w));
  vec4 texel = textureGrad(tex, texUv, ddx, ddy);
  return mix(bgColor, texel.rgb, texel.a);
}

float computeSpineGutterAlpha(float distFromSpine, float gutterHalfW) {
  if (gutterHalfW <= 0.0 || distFromSpine >= gutterHalfW) {
    return 0.0;
  }
  float t = clamp(1.0 - distFromSpine / gutterHalfW, 0.0, 1.0);
  if (t <= 0.45) {
    return mix(0.0, 0.015, t / 0.45);
  }
  if (t <= 0.82) {
    return mix(0.015, 0.05, (t - 0.45) / 0.37);
  }
  return mix(0.05, 0.10, (t - 0.82) / 0.18);
}

void computeConeCreaseParams(
  float t,
  float tiltTan,
  float frontW,
  float frontH,
  bool uncurl,
  out float axisS0,
  out float effTan
) {
  float p = uncurl ? t : (1.0 - t);
  if (!uncurl) {
    float maxAllowed = min(0.78, (1.92 * p * frontW) / max(1.0, frontH * (1.0 - 0.96 * p)));
    effTan = (maxAllowed > 0.0) ? clamp(tiltTan, -maxAllowed, maxAllowed) : 0.0;
    axisS0 = p * (frontW + 0.5 * frontH * abs(effTan));
  } else {
    float distToRest = max(0.0, 1.0 - p);
    float maxAllowed = min(0.78, (1.92 * distToRest * frontW) / frontH);
    effTan = (maxAllowed > 0.0) ? clamp(tiltTan, -maxAllowed, maxAllowed) : 0.0;
    axisS0 = p * frontW;
  }
}

vec4 shadePaperHit(
  float u,
  float v,
  bool isFront,
  vec3 NFrontWorld,
  float nFlat,
  float rLocal,
  float env,
  float aa,
  float rayK,
  bool isTwo,
  bool positiveAxis
) {
  vec2 pageUv = vec2(u, v);
  vec2 slotUv = isTwo
    ? ((isFront == (uVisualDir > 0.0)) ? pageUv : vec2(1.0 - pageUv.x, pageUv.y))
    : (positiveAxis ? pageUv : vec2(1.0 - pageUv.x, pageUv.y));
  vec2 activeSize = (isFront || !isTwo) ? uFrontRect.zw : uBackRect.zw;
  vec4 activeRadii = (isFront || !isTwo) ? uFrontRadii : uBackRadii;
  float cov = computeLocalPageEdgeCoverage(slotUv, activeSize, activeRadii, aa);
  if (cov <= 0.001) {
    return vec4(0.0);
  }

  vec3 N = normalize(isFront ? NFrontWorld : -NFrontWorld);
  // Symmetric overhead key light shades left-to-right and right-to-left curved rolls evenly.
  vec3 lightDir = normalize(vec3(0.0, -0.18, 0.984));
  float ndotl = dot(N, lightDir);
  float wrapDiff = clamp((ndotl + 0.25) / 1.25, 0.0, 1.0);
  float wrapFlat = clamp((lightDir.z + 0.25) / 1.25, 0.0, 1.0);
  float shadeRatio = pow(wrapDiff, 1.15) / max(0.001, pow(wrapFlat, 1.15));
  float rawDiffuse = clamp(mix(0.60, 1.0, shadeRatio), 0.60, 1.02);
  float bendEnv = clamp(env * 1.4, 0.0, 1.0);
  float diffuseShade = mix(1.0, rawDiffuse, bendEnv);

  float creaseDist = abs(nFlat);

  vec3 baseRgb;
  if (isFront) {
    baseRgb = samplePaperFace(uFrontTex, slotUv, uFrontUvRect, uFrontBgColor, activeSize, rayK);
  } else if (isTwo) {
    baseRgb = samplePaperFace(uBackTex, slotUv, uBackUvRect, uBackBgColor, activeSize, rayK);
  } else {
    vec3 bleed = samplePaperFace(uFrontTex, slotUv, uFrontUvRect, uFrontBgColor, activeSize, rayK);
    baseRgb = mix(uPaperBackColor, bleed, 0.14);
  }

  if (isTwo && uGutterHalfWidth > 0.0 && uGutterOpacity > 0.001) {
    float spineDist = u * activeSize.x;
    float gutterAlpha = computeSpineGutterAlpha(spineDist, uGutterHalfWidth) * clamp(uGutterOpacity, 0.0, 1.0);
    if (uGutterYRange.y > uGutterYRange.x) {
      float leafY = (isFront ? uFrontRect.y : uBackRect.y) + v * activeSize.y;
      float yCov = smoothstep(uGutterYRange.x - 1.0, uGutterYRange.x, leafY)
        * (1.0 - smoothstep(uGutterYRange.y, uGutterYRange.y + 1.0, leafY));
      gutterAlpha *= yCov;
    }
    baseRgb *= (1.0 - gutterAlpha);
  }

  float softCrest = (!isFront && rLocal > 0.5 && env > 0.001)
    ? 0.02 * env * exp(-creaseDist / max(8.0, rLocal * 1.8)) * pow(wrapDiff, 2.0)
    : 0.0;
  vec3 litRgb = clamp(baseRgb * diffuseShade + vec3(softCrest), 0.0, 1.0);
  return vec4(litRgb, 1.0) * cov;
}

vec4 blendOverPremul(vec4 under, vec4 over) {
  return over + under * (1.0 - over.a);
}

void main() {
  bool isTwo = (uIsTwoPage > 0.5);
  bool uncurl = (uUncurlIncoming > 0.5) && !isTwo;
  bool flatOnLeft = (uVisualDir > 0.0) != uncurl;
  bool positiveAxis = isTwo ? (uVisualDir > 0.0) : flatOnLeft;
  float turnSign = positiveAxis ? 1.0 : -1.0;

  float t = clamp(uSweepT, 0.0, 1.0);
  if (t <= 0.0001) {
    if (uncurl) discard;
    vec2 flatUv = (vDevPos - uFrontRect.xy) / max(vec2(1.0), uFrontRect.zw);
    if (flatUv.x < -0.002 || flatUv.x > 1.002 || flatUv.y < -0.002 || flatUv.y > 1.002) discard;
    float uFlat = positiveAxis ? flatUv.x : (1.0 - flatUv.x);
    vec4 hit = shadePaperHit(uFlat, flatUv.y, true, vec3(0.0, 0.0, 1.0), 0.0, 0.0, 0.0, 1.0, 1.0, isTwo, positiveAxis);
    if (hit.a <= 0.001) discard;
    fragColor = hit;
    return;
  }
  if (t >= 0.9999) {
    if (!isTwo && !uncurl) discard;
    vec4 rect = isTwo ? uBackRect : uFrontRect;
    vec2 flatUv = (vDevPos - rect.xy) / max(vec2(1.0), rect.zw);
    if (flatUv.x < -0.002 || flatUv.x > 1.002 || flatUv.y < -0.002 || flatUv.y > 1.002) discard;
    bool hitFront = !isTwo;
    float uFlat = isTwo
      ? ((uVisualDir > 0.0) ? (1.0 - flatUv.x) : flatUv.x)
      : (positiveAxis ? flatUv.x : (1.0 - flatUv.x));
    vec4 hit = shadePaperHit(uFlat, flatUv.y, hitFront, vec3(0.0, 0.0, hitFront ? 1.0 : -1.0), 0.0, 0.0, 0.0, 1.0, 1.0, isTwo, positiveAxis);
    if (hit.a <= 0.001) discard;
    fragColor = hit;
    return;
  }

  float frontW = max(1.0, uFrontRect.z);
  float frontH = max(1.0, uFrontRect.w);
  float backW = max(1.0, uBackRect.z);
  float backH = max(1.0, uBackRect.w);
  float r0 = max(0.0, uRadius);
  float env = max(0.0, sin(PI * t));
  float midY = uFrontRect.y + 0.5 * frontH;
  float anchorX = isTwo ? uSpineX : (flatOnLeft ? uFrontRect.x : (uFrontRect.x + frontW));

  float axisS0;
  float effTan;
  computeConeCreaseParams(t, uTiltTan, frontW, frontH, uncurl, axisS0, effTan);
  float alpha = atan(effTan);
  float nxL = cos(alpha);
  float nyL = sin(alpha);

  vec2 camCenter = vec2(isTwo ? uSpineX : (uFrontRect.x + 0.5 * frontW), midY);
  float maxSpan = max(isTwo ? (frontW + backW) : frontW, frontH);
  float camDist = max(600.0, 2.25 * maxSpan);

  float oxL = turnSign * (camCenter.x - anchorX) - axisS0;
  float dxL = turnSign * (vDevPos.x - camCenter.x);
  float dyL = vDevPos.y - camCenter.y;

  float nO = oxL * nxL;
  float tO = -oxL * nyL;
  float zO = camDist;
  float nD = dxL * nxL + dyL * nyL;
  float tD = -dxL * nyL + dyL * nxL;
  float zD = -camDist;

  float maxSinPhi = min(0.22, (0.68 * max(r0, 0.0)) / max(1.0, 0.55 * frontH));
  float sPhi = (r0 <= 0.001 || abs(uConeStrength) < 0.0001)
    ? 0.0
    : clamp(uConeStrength, -1.0, 1.0) * maxSinPhi;
  float cPhi = sqrt(max(0.0, 1.0 - sPhi * sPhi));
  float cos2 = cPhi * cPhi - sPhi * sPhi;
  bool useCyl = (abs(sPhi) < 0.003);
  float signS = (sPhi >= 0.0) ? 1.0 : -1.0;
  float absS = abs(sPhi);
  float coneDistL = useCyl ? 0.0 : (r0 / max(1e-5, absS));

  // Evaluate Zone 2 cone/cylinder discriminant unconditionally so fwidth(disc) has zero artifacts.
  float A = cPhi * cPhi * nD * nD + cos2 * zD * zD - 2.0 * cPhi * sPhi * tD * zD;
  float B = 2.0 * (cPhi * cPhi * nO * nD + cos2 * zO * zD - cPhi * (r0 * zD + sPhi * (tO * zD + tD * zO)));
  float C = cPhi * cPhi * nO * nO + cos2 * zO * zO - 2.0 * cPhi * (r0 + sPhi * tO) * zO;
  float disc = B * B - 4.0 * A * C;
  float silAA = max(1e-4, fwidth(disc) * 1.25);
  float silCov = smoothstep(0.0, silAA, disc);

  vec4 outColor = vec4(0.0);

  // Layer 1: Zone 1 flat sheet resting on the desk (k = 1, z = 0).
  float n1 = nO + nD;
  float t1 = tO + tD;
  if (r0 <= 0.001 || n1 <= 0.001) {
    float s1 = axisS0 + n1 * nxL - t1 * nyL;
    float yRel1 = n1 * nyL + t1 * nxL;
    float u1 = s1 / frontW;
    float v1 = yRel1 / frontH + 0.5;
    if (u1 >= -0.005 && u1 <= 1.005 && v1 >= -0.005 && v1 <= 1.005) {
      float rLocal1 = max(0.0, r0 + sPhi * t1);
      outColor = shadePaperHit(u1, v1, true, vec3(0.0, 0.0, 1.0), n1, rLocal1, env, 1.0, 1.0, isTwo, positiveAxis);
      // Apply the smooth Gaussian under-flap cast shadow onto Zone 1 RGB only (preserve premultiplied alpha)
      // so shading hugs the folded flap and flows seamlessly across the center spine with CURL_SHADOW_FS.
      if (r0 > 0.001 && uShadowAlpha > 0.001) {
        float underFlapShadow = computeUnderFlapShadowAlpha(
          n1,
          t1,
          frontW,
          frontH,
          axisS0,
          nxL,
          nyL,
          r0,
          sPhi,
          uShadowAlpha
        );
        outColor.rgb *= (1.0 - underFlapShadow);
      }
    }
  }

  // Solve both Zone 2 quadratic roots (k1 <= k2) when disc >= 0 and r0 > 0.001.
  bool hitK1 = false;
  vec4 colK1 = vec4(0.0);
  float k1Val = 2.0;

  if (r0 > 0.001 && disc >= 0.0 && abs(A) > 1e-8) {
    float sq = sqrt(max(0.0, disc));
    float rLo = (-B - sq) / (2.0 * A);
    float rHi = (-B + sq) / (2.0 * A);
    if (rHi < rLo) {
      float tmp = rLo;
      rLo = rHi;
      rHi = tmp;
    }

    // Layer 2: farther Zone 2 intersection (rHi).
    if (rHi > 0.01 && rHi <= 1.0005) {
      float nH = nO + rHi * nD;
      float tH = tO + rHi * tD;
      float zH = zO + rHi * zD;
      float rLocalH = r0 + sPhi * tH;
      if (rLocalH > 0.001) {
        bool validH = false;
        float betaH = 0.0;
        float nFlatH = 0.0;
        float tFlatH = 0.0;
        if (useCyl) {
          betaH = atan(nH, r0 - zH);
          if (betaH >= -0.001 && betaH <= PI + 0.001) {
            betaH = clamp(betaH, 0.0, PI);
            nFlatH = r0 * betaH;
            tFlatH = tH;
            validH = true;
          }
        } else {
          float tCH = signS * tH;
          float u3H = coneDistL + tCH;
          float b2H = absS * u3H - cPhi * zH;
          betaH = atan(nH, b2H);
          if (betaH >= -0.001 && betaH <= PI + 0.001) {
            betaH = clamp(betaH, 0.0, PI);
            float rhoH = length(vec3(nH, u3H, zH));
            float thH = betaH * absS;
            float rhoMinusL = (2.0 * coneDistL * tCH + tCH * tCH + nH * nH + zH * zH) / max(1e-4, rhoH + coneDistL);
            float sinHalf = sin(0.5 * thH);
            nFlatH = rhoH * sin(thH);
            tFlatH = signS * (rhoMinusL * cos(thH) - 2.0 * coneDistL * sinHalf * sinHalf);
            validH = true;
          }
        }
        if (validH) {
          float uH = (axisS0 + nFlatH * nxL - tFlatH * nyL) / frontW;
          float vH = (nFlatH * nyL + tFlatH * nxL) / frontH + 0.5;
          if (uH >= -0.005 && uH <= 1.005 && vH >= -0.005 && vH <= 1.005) {
            float sinB = sin(betaH);
            float cosB = cos(betaH);
            float nCN = -cPhi * sinB;
            float nCT = sPhi * cPhi * (1.0 - cosB);
            float nCZ = sPhi * sPhi + cPhi * cPhi * cosB;
            bool frontHFace = (-(nCN * nD + nCT * tD + nCZ * zD) >= 0.0);
            vec3 NWorldH = vec3(turnSign * (nCN * nxL - nCT * nyL), nCN * nyL + nCT * nxL, nCZ);
            vec4 cH = shadePaperHit(uH, vH, frontHFace, NWorldH, nFlatH, rLocalH, env, max(0.85, 1.15 * rHi), rHi, isTwo, positiveAxis);
            if (frontHFace && r0 > 0.001 && uShadowAlpha > 0.001) {
              float underFlapShadowH = computeUnderFlapShadowAlpha(
                nH, tH, frontW, frontH, axisS0, nxL, nyL, r0, sPhi, uShadowAlpha
              );
              cH.rgb *= (1.0 - underFlapShadowH);
            }
            cH *= silCov;
            outColor = blendOverPremul(outColor, cH);
          }
        }
      }
    }

    // Prepare nearer Zone 2 intersection (rLo) for Layer 3.
    if (rLo > 0.01 && rLo <= 1.0005) {
      float nL = nO + rLo * nD;
      float tL = tO + rLo * tD;
      float zL = zO + rLo * zD;
      float rLocalL = r0 + sPhi * tL;
      if (rLocalL > 0.001) {
        bool validL = false;
        float betaL = 0.0;
        float nFlatL = 0.0;
        float tFlatL = 0.0;
        if (useCyl) {
          betaL = atan(nL, r0 - zL);
          if (betaL >= -0.001 && betaL <= PI + 0.001) {
            betaL = clamp(betaL, 0.0, PI);
            nFlatL = r0 * betaL;
            tFlatL = tL;
            validL = true;
          }
        } else {
          float tCL = signS * tL;
          float u3L = coneDistL + tCL;
          float b2L = absS * u3L - cPhi * zL;
          betaL = atan(nL, b2L);
          if (betaL >= -0.001 && betaL <= PI + 0.001) {
            betaL = clamp(betaL, 0.0, PI);
            float rhoL = length(vec3(nL, u3L, zL));
            float thL = betaL * absS;
            float rhoMinusL = (2.0 * coneDistL * tCL + tCL * tCL + nL * nL + zL * zL) / max(1e-4, rhoL + coneDistL);
            float sinHalf = sin(0.5 * thL);
            nFlatL = rhoL * sin(thL);
            tFlatL = signS * (rhoMinusL * cos(thL) - 2.0 * coneDistL * sinHalf * sinHalf);
            validL = true;
          }
        }
        if (validL) {
          float uL = (axisS0 + nFlatL * nxL - tFlatL * nyL) / frontW;
          float vL = (nFlatL * nyL + tFlatL * nxL) / frontH + 0.5;
          if (uL >= -0.005 && uL <= 1.005 && vL >= -0.005 && vL <= 1.005) {
            float sinB = sin(betaL);
            float cosB = cos(betaL);
            float nCN = -cPhi * sinB;
            float nCT = sPhi * cPhi * (1.0 - cosB);
            float nCZ = sPhi * sPhi + cPhi * cPhi * cosB;
            bool frontLFace = (-(nCN * nD + nCT * tD + nCZ * zD) >= 0.0);
            vec3 NWorldL = vec3(turnSign * (nCN * nxL - nCT * nyL), nCN * nyL + nCT * nxL, nCZ);
            vec4 cL = shadePaperHit(uL, vL, frontLFace, NWorldL, nFlatL, rLocalL, env, max(0.85, 1.15 * rLo), rLo, isTwo, positiveAxis);
            if (frontLFace && r0 > 0.001 && uShadowAlpha > 0.001) {
              float underFlapShadowL = computeUnderFlapShadowAlpha(
                nL, tL, frontW, frontH, axisS0, nxL, nyL, r0, sPhi, uShadowAlpha
              );
              cL.rgb *= (1.0 - underFlapShadowL);
            }
            colK1 = cL * silCov;
            hitK1 = true;
            k1Val = rLo;
          }
        }
      }
    }
  }

  // Evaluate Zone 3 upper folded sheet (cos2 * z - 2 * cPhi * (r0 + sPhi * t) = 0) for Layer 3.
  bool hitZ3 = false;
  vec4 colZ3 = vec4(0.0);
  float kZ3 = 2.0;

  if (r0 > 0.001) {
    float denom3 = cos2 * zD - 2.0 * cPhi * sPhi * tD;
    if (abs(denom3) > 1e-6) {
      float k3 = (2.0 * cPhi * (r0 + sPhi * tO) - cos2 * zO) / denom3;
      if (k3 > 0.01 && k3 < 1.0) {
        float n3 = nO + k3 * nD;
        float t3 = tO + k3 * tD;
        float z3 = zO + k3 * zD;
        if (n3 <= 0.001) {
          float nAdj = n3;
          float tAdj = t3;
          if (isTwo && (abs(backW - frontW) > 0.5 || abs(backH - frontH) > 0.5)) {
            float xLocal3 = axisS0 + n3 * nxL - t3 * nyL;
            if (xLocal3 < 0.0) {
              float tBlend = smoothstep(0.65, 1.0, t);
              float backMix = clamp(-xLocal3 / max(1.0, backW), 0.0, 1.0) * tBlend;
              float yLocal3 = n3 * nyL + t3 * nxL;
              float xRel = xLocal3 * (frontW / mix(frontW, backW, tBlend));
              float yBackRel = ((midY + yLocal3) - (uBackRect.y + 0.5 * backH)) * (frontH / backH);
              float yAdj = mix(yLocal3, yBackRel, backMix);
              nAdj = (xRel - axisS0) * nxL + yAdj * nyL;
              tAdj = -(xRel - axisS0) * nyL + yAdj * nxL;
            }
          }

          bool valid3 = false;
          float nFlat3 = 0.0;
          float tFlat3 = 0.0;
          if (useCyl) {
            nFlat3 = PI * r0 - min(0.0, nAdj);
            tFlat3 = tAdj;
            valid3 = true;
          } else {
            float tC3 = signS * tAdj;
            float uApex3 = coneDistL + tC3;
            float alongTop = uApex3 * cos2 + z3 * (2.0 * absS * cPhi);
            if (alongTop > 0.001) {
              float negN = max(0.0, -nAdj);
              float rho3 = length(vec2(alongTop, negN));
              float th3 = PI * absS + atan(negN, alongTop);
              float dAlong = alongTop - coneDistL;
              float rhoMinusL = (2.0 * coneDistL * dAlong + dAlong * dAlong + negN * negN) / max(1e-4, rho3 + coneDistL);
              float sinHalf = sin(0.5 * th3);
              nFlat3 = rho3 * sin(th3);
              tFlat3 = signS * (rhoMinusL * cos(th3) - 2.0 * coneDistL * sinHalf * sinHalf);
              valid3 = true;
            }
          }

          if (valid3) {
            float u3 = (axisS0 + nFlat3 * nxL - tFlat3 * nyL) / frontW;
            float v3 = (nFlat3 * nyL + tFlat3 * nxL) / frontH + 0.5;
            if (u3 >= -0.005 && u3 <= 1.005 && v3 >= -0.005 && v3 <= 1.005) {
              float nCT3 = 2.0 * sPhi * cPhi;
              float nCZ3 = -cos2;
              vec3 NWorld3 = vec3(turnSign * (-nCT3 * nyL), nCT3 * nxL, nCZ3);
              colZ3 = shadePaperHit(u3, v3, false, NWorld3, nFlat3, max(1.0, r0 + sPhi * tAdj), env, max(0.85, 1.15 * k3), k3, isTwo, positiveAxis);
              hitZ3 = (colZ3.a > 0.001);
              kZ3 = k3;
            }
          }
        }
      }
    }
  }

  // Layer 3: composite upper sheet (whichever of Zone 3 or Zone 2 rLo lies closer to camera).
  if (hitZ3 && hitK1) {
    if (kZ3 <= k1Val) {
      outColor = blendOverPremul(outColor, colK1);
      outColor = blendOverPremul(outColor, colZ3);
    } else {
      outColor = blendOverPremul(outColor, colZ3);
      outColor = blendOverPremul(outColor, colK1);
    }
  } else if (hitZ3) {
    outColor = blendOverPremul(outColor, colZ3);
  } else if (hitK1) {
    outColor = blendOverPremul(outColor, colK1);
  }

  // Fade single pages smoothly as they flip out into empty space (and symmetrically when uncurling in),
  // leaving two-page spreads and book-cover opening/closing curls completely opaque.
  if (!isTwo) {
    float uExit = uncurl ? (1.0 - t) : t;
    float overhang = clamp(-turnSign * (vDevPos.x - anchorX) / frontW, 0.0, 1.0);
    float tailFade = 1.0 - smoothstep(0.72, 1.0, uExit);
    float voidProgress = smoothstep(0.40, 0.92, uExit);
    float voidFade = 1.0 - smoothstep(0.0, 1.05, overhang) * voidProgress * 0.70;
    outColor *= (tailFade * voidFade);
  }

  if (outColor.a <= 0.001) discard;
  fragColor = outColor;
}
`;

function compileGlShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn("Paper curl WebGL2 shader compile failed:", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkGlProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string
): WebGLProgram | null {
  const vs = compileGlShader(gl, gl.VERTEX_SHADER, vsSource);
  if (!vs) return null;
  const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!fs) {
    gl.deleteShader(vs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn("Paper curl WebGL2 program link failed:", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

export interface PaperCurlGlPipeline {
  quadVao: WebGLVertexArrayObject;
  quadVbo: WebGLBuffer;
  flatProgram: WebGLProgram;
  flatCanvasSizeLoc: WebGLUniformLocation | null;
  flatQuadRectLoc: WebGLUniformLocation | null;
  flatUvRectLoc: WebGLUniformLocation | null;
  flatClipRectLoc: WebGLUniformLocation | null;
  flatRadiiLoc: WebGLUniformLocation | null;
  flatUvSubRectLoc: WebGLUniformLocation | null;
  flatBgColorLoc: WebGLUniformLocation | null;
  flatTexLoc: WebGLUniformLocation | null;
  gutterProgram: WebGLProgram;
  gutterCanvasSizeLoc: WebGLUniformLocation | null;
  gutterQuadRectLoc: WebGLUniformLocation | null;
  gutterUvRectLoc: WebGLUniformLocation | null;
  gutterSeamSideLoc: WebGLUniformLocation | null;
  dropShadowProgram: WebGLProgram;
  dropShadowCanvasSizeLoc: WebGLUniformLocation | null;
  dropShadowQuadRectLoc: WebGLUniformLocation | null;
  dropShadowUvRectLoc: WebGLUniformLocation | null;
  dropShadowBoxRectLoc: WebGLUniformLocation | null;
  dropShadowRadiiLoc: WebGLUniformLocation | null;
  dropShadowSigmaLoc: WebGLUniformLocation | null;
  dropShadowMaxAlphaLoc: WebGLUniformLocation | null;
  shadowProgram: WebGLProgram;
  shadowCanvasSizeLoc: WebGLUniformLocation | null;
  shadowQuadRectLoc: WebGLUniformLocation | null;
  shadowUvRectLoc: WebGLUniformLocation | null;
  shadowFrontRectLoc: WebGLUniformLocation | null;
  shadowBackRectLoc: WebGLUniformLocation | null;
  shadowFrontRadiiLoc: WebGLUniformLocation | null;
  shadowBackRadiiLoc: WebGLUniformLocation | null;
  shadowFrontClipRectLoc: WebGLUniformLocation | null;
  shadowBackClipRectLoc: WebGLUniformLocation | null;
  shadowFrontClipRadiiLoc: WebGLUniformLocation | null;
  shadowBackClipRadiiLoc: WebGLUniformLocation | null;
  shadowSpineXLoc: WebGLUniformLocation | null;
  shadowRadiusLoc: WebGLUniformLocation | null;
  shadowTiltTanLoc: WebGLUniformLocation | null;
  shadowConeStrengthLoc: WebGLUniformLocation | null;
  shadowVisualDirLoc: WebGLUniformLocation | null;
  shadowIsTwoPageLoc: WebGLUniformLocation | null;
  shadowUncurlIncomingLoc: WebGLUniformLocation | null;
  shadowSweepTLoc: WebGLUniformLocation | null;
  shadowAlphaLoc: WebGLUniformLocation | null;
  shadowSidesLoc: WebGLUniformLocation | null;
  coneProgram: WebGLProgram;
  coneCanvasSizeLoc: WebGLUniformLocation | null;
  coneQuadRectLoc: WebGLUniformLocation | null;
  coneUvRectLoc: WebGLUniformLocation | null;
  coneFrontRectLoc: WebGLUniformLocation | null;
  coneBackRectLoc: WebGLUniformLocation | null;
  coneFrontRadiiLoc: WebGLUniformLocation | null;
  coneBackRadiiLoc: WebGLUniformLocation | null;
  coneFrontUvRectLoc: WebGLUniformLocation | null;
  coneBackUvRectLoc: WebGLUniformLocation | null;
  coneFrontBgColorLoc: WebGLUniformLocation | null;
  coneBackBgColorLoc: WebGLUniformLocation | null;
  coneSpineXLoc: WebGLUniformLocation | null;
  coneRadiusLoc: WebGLUniformLocation | null;
  coneTiltTanLoc: WebGLUniformLocation | null;
  coneConeStrengthLoc: WebGLUniformLocation | null;
  coneVisualDirLoc: WebGLUniformLocation | null;
  coneIsTwoPageLoc: WebGLUniformLocation | null;
  coneUncurlIncomingLoc: WebGLUniformLocation | null;
  coneSweepTLoc: WebGLUniformLocation | null;
  coneShadowAlphaLoc: WebGLUniformLocation | null;
  conePaperBackColorLoc: WebGLUniformLocation | null;
  coneGutterHalfWidthLoc: WebGLUniformLocation | null;
  coneGutterOpacityLoc: WebGLUniformLocation | null;
  coneGutterYRangeLoc: WebGLUniformLocation | null;
  coneFrontTexLoc: WebGLUniformLocation | null;
  coneBackTexLoc: WebGLUniformLocation | null;
}

/** Compiles the shared per-pixel 3D perspective cone paper-curl shaders. */
export function createPaperCurlGlPipeline(gl: WebGL2RenderingContext): PaperCurlGlPipeline | null {
  const flatProgram = linkGlProgram(gl, CURL_FLAT_VS, CURL_FLAT_FS);
  const gutterProgram = linkGlProgram(gl, CURL_FLAT_VS, CURL_GUTTER_FS);
  const dropShadowProgram = linkGlProgram(gl, CURL_FLAT_VS, CURL_DROP_SHADOW_FS);
  const shadowProgram = linkGlProgram(gl, CURL_FLAT_VS, CURL_SHADOW_FS);
  const coneProgram = linkGlProgram(gl, CURL_FLAT_VS, CURL_CONE_FS);
  const quadVao = gl.createVertexArray();
  const quadVbo = gl.createBuffer();

  if (
    !flatProgram ||
    !gutterProgram ||
    !dropShadowProgram ||
    !shadowProgram ||
    !coneProgram ||
    !quadVao ||
    !quadVbo
  ) {
    if (flatProgram) gl.deleteProgram(flatProgram);
    if (gutterProgram) gl.deleteProgram(gutterProgram);
    if (dropShadowProgram) gl.deleteProgram(dropShadowProgram);
    if (shadowProgram) gl.deleteProgram(shadowProgram);
    if (coneProgram) gl.deleteProgram(coneProgram);
    if (quadVao) gl.deleteVertexArray(quadVao);
    if (quadVbo) gl.deleteBuffer(quadVbo);
    return null;
  }

  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    gl.STATIC_DRAW
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  return {
    quadVao,
    quadVbo,
    flatProgram,
    flatCanvasSizeLoc: gl.getUniformLocation(flatProgram, "uCanvasSize"),
    flatQuadRectLoc: gl.getUniformLocation(flatProgram, "uQuadRect"),
    flatUvRectLoc: gl.getUniformLocation(flatProgram, "uUvRect"),
    flatClipRectLoc: gl.getUniformLocation(flatProgram, "uClipRect"),
    flatRadiiLoc: gl.getUniformLocation(flatProgram, "uRadii"),
    flatUvSubRectLoc: gl.getUniformLocation(flatProgram, "uUvSubRect"),
    flatBgColorLoc: gl.getUniformLocation(flatProgram, "uBgColor"),
    flatTexLoc: gl.getUniformLocation(flatProgram, "uTex"),
    gutterProgram,
    gutterCanvasSizeLoc: gl.getUniformLocation(gutterProgram, "uCanvasSize"),
    gutterQuadRectLoc: gl.getUniformLocation(gutterProgram, "uQuadRect"),
    gutterUvRectLoc: gl.getUniformLocation(gutterProgram, "uUvRect"),
    gutterSeamSideLoc: gl.getUniformLocation(gutterProgram, "uSeamSide"),
    dropShadowProgram,
    dropShadowCanvasSizeLoc: gl.getUniformLocation(dropShadowProgram, "uCanvasSize"),
    dropShadowQuadRectLoc: gl.getUniformLocation(dropShadowProgram, "uQuadRect"),
    dropShadowUvRectLoc: gl.getUniformLocation(dropShadowProgram, "uUvRect"),
    dropShadowBoxRectLoc: gl.getUniformLocation(dropShadowProgram, "uBoxRect"),
    dropShadowRadiiLoc: gl.getUniformLocation(dropShadowProgram, "uRadii"),
    dropShadowSigmaLoc: gl.getUniformLocation(dropShadowProgram, "uSigma"),
    dropShadowMaxAlphaLoc: gl.getUniformLocation(dropShadowProgram, "uMaxAlpha"),
    shadowProgram,
    shadowCanvasSizeLoc: gl.getUniformLocation(shadowProgram, "uCanvasSize"),
    shadowQuadRectLoc: gl.getUniformLocation(shadowProgram, "uQuadRect"),
    shadowUvRectLoc: gl.getUniformLocation(shadowProgram, "uUvRect"),
    shadowFrontRectLoc: gl.getUniformLocation(shadowProgram, "uFrontRect"),
    shadowBackRectLoc: gl.getUniformLocation(shadowProgram, "uBackRect"),
    shadowFrontRadiiLoc: gl.getUniformLocation(shadowProgram, "uFrontRadii"),
    shadowBackRadiiLoc: gl.getUniformLocation(shadowProgram, "uBackRadii"),
    shadowFrontClipRectLoc: gl.getUniformLocation(shadowProgram, "uShadowFrontClipRect"),
    shadowBackClipRectLoc: gl.getUniformLocation(shadowProgram, "uShadowBackClipRect"),
    shadowFrontClipRadiiLoc: gl.getUniformLocation(shadowProgram, "uShadowFrontClipRadii"),
    shadowBackClipRadiiLoc: gl.getUniformLocation(shadowProgram, "uShadowBackClipRadii"),
    shadowSpineXLoc: gl.getUniformLocation(shadowProgram, "uSpineX"),
    shadowRadiusLoc: gl.getUniformLocation(shadowProgram, "uRadius"),
    shadowTiltTanLoc: gl.getUniformLocation(shadowProgram, "uTiltTan"),
    shadowConeStrengthLoc: gl.getUniformLocation(shadowProgram, "uConeStrength"),
    shadowVisualDirLoc: gl.getUniformLocation(shadowProgram, "uVisualDir"),
    shadowIsTwoPageLoc: gl.getUniformLocation(shadowProgram, "uIsTwoPage"),
    shadowUncurlIncomingLoc: gl.getUniformLocation(shadowProgram, "uUncurlIncoming"),
    shadowSweepTLoc: gl.getUniformLocation(shadowProgram, "uSweepT"),
    shadowAlphaLoc: gl.getUniformLocation(shadowProgram, "uShadowAlpha"),
    shadowSidesLoc: gl.getUniformLocation(shadowProgram, "uShadowSides"),
    coneProgram,
    coneCanvasSizeLoc: gl.getUniformLocation(coneProgram, "uCanvasSize"),
    coneQuadRectLoc: gl.getUniformLocation(coneProgram, "uQuadRect"),
    coneUvRectLoc: gl.getUniformLocation(coneProgram, "uUvRect"),
    coneFrontRectLoc: gl.getUniformLocation(coneProgram, "uFrontRect"),
    coneBackRectLoc: gl.getUniformLocation(coneProgram, "uBackRect"),
    coneFrontRadiiLoc: gl.getUniformLocation(coneProgram, "uFrontRadii"),
    coneBackRadiiLoc: gl.getUniformLocation(coneProgram, "uBackRadii"),
    coneFrontUvRectLoc: gl.getUniformLocation(coneProgram, "uFrontUvRect"),
    coneBackUvRectLoc: gl.getUniformLocation(coneProgram, "uBackUvRect"),
    coneFrontBgColorLoc: gl.getUniformLocation(coneProgram, "uFrontBgColor"),
    coneBackBgColorLoc: gl.getUniformLocation(coneProgram, "uBackBgColor"),
    coneSpineXLoc: gl.getUniformLocation(coneProgram, "uSpineX"),
    coneRadiusLoc: gl.getUniformLocation(coneProgram, "uRadius"),
    coneTiltTanLoc: gl.getUniformLocation(coneProgram, "uTiltTan"),
    coneConeStrengthLoc: gl.getUniformLocation(coneProgram, "uConeStrength"),
    coneVisualDirLoc: gl.getUniformLocation(coneProgram, "uVisualDir"),
    coneIsTwoPageLoc: gl.getUniformLocation(coneProgram, "uIsTwoPage"),
    coneUncurlIncomingLoc: gl.getUniformLocation(coneProgram, "uUncurlIncoming"),
    coneSweepTLoc: gl.getUniformLocation(coneProgram, "uSweepT"),
    coneShadowAlphaLoc: gl.getUniformLocation(coneProgram, "uShadowAlpha"),
    conePaperBackColorLoc: gl.getUniformLocation(coneProgram, "uPaperBackColor"),
    coneGutterHalfWidthLoc: gl.getUniformLocation(coneProgram, "uGutterHalfWidth"),
    coneGutterOpacityLoc: gl.getUniformLocation(coneProgram, "uGutterOpacity"),
    coneGutterYRangeLoc: gl.getUniformLocation(coneProgram, "uGutterYRange"),
    coneFrontTexLoc: gl.getUniformLocation(coneProgram, "uFrontTex"),
    coneBackTexLoc: gl.getUniformLocation(coneProgram, "uBackTex"),
  };
}

/** Releases WebGL programs and buffers owned by `PaperCurlGlPipeline`. */
export function destroyPaperCurlGlPipeline(
  gl: WebGL2RenderingContext,
  pipeline: PaperCurlGlPipeline | null
): void {
  if (!pipeline) return;
  gl.deleteVertexArray(pipeline.quadVao);
  gl.deleteBuffer(pipeline.quadVbo);
  gl.deleteProgram(pipeline.flatProgram);
  gl.deleteProgram(pipeline.gutterProgram);
  gl.deleteProgram(pipeline.dropShadowProgram);
  gl.deleteProgram(pipeline.shadowProgram);
  gl.deleteProgram(pipeline.coneProgram);
}

export interface PaperCurlDrawParams {
  devW: number;
  devH: number;
  clipDevW: number;
  clipDevH: number;
  frontRect: [number, number, number, number];
  backRect: [number, number, number, number];
  frontRadii: [number, number, number, number];
  backRadii: [number, number, number, number];
  frontTex: WebGLTexture;
  backTex: WebGLTexture;
  frontUvRect?: GlUvRect;
  backUvRect?: GlUvRect;
  frontBgColor?: [number, number, number];
  backBgColor?: [number, number, number];
  spineX: number;
  axisOffset: number;
  radius: number;
  tiltTan: number;
  coneStrength?: number;
  visualDirection: 1 | -1;
  isTwoPage: boolean;
  uncurlIncoming: boolean;
  sweepT: number;
  shadowAlpha: number;
  shadowSides?: [number, number];
  shadowFrontClipRect?: [number, number, number, number];
  shadowBackClipRect?: [number, number, number, number];
  shadowFrontClipRadii?: [number, number, number, number];
  shadowBackClipRadii?: [number, number, number, number];
  paperBackColor: [number, number, number];
  gutterHalfWidthDev?: number;
  gutterOpacity?: number;
  gutterYRangeDev?: [number, number] | null;
}

/**
 * Draws the cast shadow quad and the per-pixel 3D perspective cone/cylinder paper curl pass.
 * Assumes premultiplied blending (`ONE, ONE_MINUS_SRC_ALPHA`) can be toggled cleanly.
 */
export function drawPaperCurlPass(
  gl: WebGL2RenderingContext,
  pipeline: PaperCurlGlPipeline,
  params: PaperCurlDrawParams
): void {
  const {
    devW,
    devH,
    clipDevW,
    clipDevH,
    frontRect,
    backRect,
    frontRadii,
    backRadii,
    frontTex,
    backTex,
    spineX,
    radius,
    tiltTan,
    visualDirection,
    isTwoPage,
    uncurlIncoming,
    sweepT,
    shadowAlpha,
    paperBackColor,
  } = params;

  const frontUv = params.frontUvRect ?? { x: 0, y: 0, w: 1, h: 1 };
  const backUv = params.backUvRect ?? { x: 0, y: 0, w: 1, h: 1 };
  const frontBg = params.frontBgColor ?? [1, 1, 1];
  const backBg = params.backBgColor ?? [1, 1, 1];
  const gutterHalfWidthDev = Math.max(0, params.gutterHalfWidthDev ?? 0);
  const gutterOpacity =
    typeof params.gutterOpacity === "number" && Number.isFinite(params.gutterOpacity)
      ? clamp01(params.gutterOpacity)
      : 1;
  const shadowSides: [number, number] = params.shadowSides ?? [1, 1];
  const coneStrength =
    typeof params.coneStrength === "number" && Number.isFinite(params.coneStrength)
      ? params.coneStrength
      : 0.45;

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.bindVertexArray(pipeline.quadVao);

  if (shadowAlpha > 0.001 && (shadowSides[0] > 0.5 || shadowSides[1] > 0.5)) {
    const sFrontRect = params.shadowFrontClipRect ?? frontRect;
    const sBackRect = params.shadowBackClipRect ?? backRect;
    const sFrontRadii = params.shadowFrontClipRadii ?? frontRadii;
    const sBackRadii = params.shadowBackClipRadii ?? backRadii;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    if (shadowSides[0] > 0.5 && sFrontRect[2] > 0 && sFrontRect[3] > 0) {
      minX = Math.min(minX, sFrontRect[0]);
      minY = Math.min(minY, sFrontRect[1]);
      maxX = Math.max(maxX, sFrontRect[0] + sFrontRect[2]);
      maxY = Math.max(maxY, sFrontRect[1] + sFrontRect[3]);
    }
    if (isTwoPage && shadowSides[1] > 0.5 && sBackRect[2] > 0 && sBackRect[3] > 0) {
      minX = Math.min(minX, sBackRect[0]);
      minY = Math.min(minY, sBackRect[1]);
      maxX = Math.max(maxX, sBackRect[0] + sBackRect[2]);
      maxY = Math.max(maxY, sBackRect[1] + sBackRect[3]);
    }

    const sx = Number.isFinite(minX) ? Math.max(0, minX) : 0;
    const sy = Number.isFinite(minY) ? Math.max(0, minY) : 0;
    const ex = Number.isFinite(maxX) ? Math.min(clipDevW, maxX) : 0;
    const ey = Number.isFinite(maxY) ? Math.min(clipDevH, maxY) : 0;
    if (ex > sx && ey > sy) {
      gl.useProgram(pipeline.shadowProgram);
      gl.uniform2f(pipeline.shadowCanvasSizeLoc, devW, devH);
      gl.uniform4f(pipeline.shadowQuadRectLoc, sx, sy, ex - sx, ey - sy);
      gl.uniform4f(pipeline.shadowUvRectLoc, 0, 0, 1, 1);
      gl.uniform4f(pipeline.shadowFrontRectLoc, frontRect[0], frontRect[1], frontRect[2], frontRect[3]);
      gl.uniform4f(pipeline.shadowBackRectLoc, backRect[0], backRect[1], backRect[2], backRect[3]);
      gl.uniform4f(pipeline.shadowFrontRadiiLoc, frontRadii[0], frontRadii[1], frontRadii[2], frontRadii[3]);
      gl.uniform4f(pipeline.shadowBackRadiiLoc, backRadii[0], backRadii[1], backRadii[2], backRadii[3]);
      gl.uniform4f(pipeline.shadowFrontClipRectLoc, sFrontRect[0], sFrontRect[1], sFrontRect[2], sFrontRect[3]);
      gl.uniform4f(pipeline.shadowBackClipRectLoc, sBackRect[0], sBackRect[1], sBackRect[2], sBackRect[3]);
      gl.uniform4f(pipeline.shadowFrontClipRadiiLoc, sFrontRadii[0], sFrontRadii[1], sFrontRadii[2], sFrontRadii[3]);
      gl.uniform4f(pipeline.shadowBackClipRadiiLoc, sBackRadii[0], sBackRadii[1], sBackRadii[2], sBackRadii[3]);
      gl.uniform1f(pipeline.shadowSpineXLoc, spineX);
      gl.uniform1f(pipeline.shadowRadiusLoc, radius);
      gl.uniform1f(pipeline.shadowTiltTanLoc, tiltTan);
      gl.uniform1f(pipeline.shadowConeStrengthLoc, coneStrength);
      gl.uniform1f(pipeline.shadowVisualDirLoc, visualDirection);
      gl.uniform1f(pipeline.shadowIsTwoPageLoc, isTwoPage ? 1.0 : 0.0);
      gl.uniform1f(pipeline.shadowUncurlIncomingLoc, uncurlIncoming ? 1.0 : 0.0);
      gl.uniform1f(pipeline.shadowSweepTLoc, sweepT);
      gl.uniform1f(pipeline.shadowAlphaLoc, shadowAlpha);
      gl.uniform2f(pipeline.shadowSidesLoc, shadowSides[0], shadowSides[1]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  const gutterYRangeDev = params.gutterYRangeDev ?? null;
  gl.useProgram(pipeline.coneProgram);
  gl.uniform2f(pipeline.coneCanvasSizeLoc, devW, devH);
  gl.uniform4f(pipeline.coneQuadRectLoc, 0, 0, clipDevW, clipDevH);
  gl.uniform4f(pipeline.coneUvRectLoc, 0, 0, 1, 1);
  gl.uniform4f(pipeline.coneFrontRectLoc, frontRect[0], frontRect[1], frontRect[2], frontRect[3]);
  gl.uniform4f(pipeline.coneBackRectLoc, backRect[0], backRect[1], backRect[2], backRect[3]);
  gl.uniform4f(pipeline.coneFrontRadiiLoc, frontRadii[0], frontRadii[1], frontRadii[2], frontRadii[3]);
  gl.uniform4f(pipeline.coneBackRadiiLoc, backRadii[0], backRadii[1], backRadii[2], backRadii[3]);
  gl.uniform4f(pipeline.coneFrontUvRectLoc, frontUv.x, frontUv.y, frontUv.w, frontUv.h);
  gl.uniform4f(pipeline.coneBackUvRectLoc, backUv.x, backUv.y, backUv.w, backUv.h);
  gl.uniform3f(pipeline.coneFrontBgColorLoc, frontBg[0], frontBg[1], frontBg[2]);
  gl.uniform3f(pipeline.coneBackBgColorLoc, backBg[0], backBg[1], backBg[2]);
  gl.uniform1f(pipeline.coneSpineXLoc, spineX);
  gl.uniform1f(pipeline.coneRadiusLoc, radius);
  gl.uniform1f(pipeline.coneTiltTanLoc, tiltTan);
  gl.uniform1f(pipeline.coneConeStrengthLoc, coneStrength);
  gl.uniform1f(pipeline.coneVisualDirLoc, visualDirection);
  gl.uniform1f(pipeline.coneIsTwoPageLoc, isTwoPage ? 1.0 : 0.0);
  gl.uniform1f(pipeline.coneUncurlIncomingLoc, uncurlIncoming ? 1.0 : 0.0);
  gl.uniform1f(pipeline.coneSweepTLoc, sweepT);
  gl.uniform1f(pipeline.coneShadowAlphaLoc, shadowAlpha);
  gl.uniform3f(pipeline.conePaperBackColorLoc, paperBackColor[0], paperBackColor[1], paperBackColor[2]);
  gl.uniform1f(pipeline.coneGutterHalfWidthLoc, gutterHalfWidthDev);
  gl.uniform1f(pipeline.coneGutterOpacityLoc, gutterOpacity);
  gl.uniform2f(
    pipeline.coneGutterYRangeLoc,
    gutterYRangeDev ? gutterYRangeDev[0] : 0,
    gutterYRangeDev ? gutterYRangeDev[1] : 0
  );

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, frontTex);
  gl.uniform1i(pipeline.coneFrontTexLoc, 0);

  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, backTex);
  gl.uniform1i(pipeline.coneBackTexLoc, 1);

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindVertexArray(null);
}

export type CurlTextureSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

export interface DomImagePageSpec {
  image: CurlTextureSource;
  xCss: number;
  yCss: number;
  widthCss: number;
  heightCss: number;
  radiiCss: [number, number, number, number];
  uvRect?: GlUvRect;
  bgColor?: [number, number, number];
}

export interface DomImageCurlSessionSpec {
  hostEl: HTMLElement;
  cssWidth: number;
  cssHeight: number;
  leftCss: number;
  topCss: number;
  dpr: number;
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  isTwoPage: boolean;
  uncurlIncoming: boolean;
  gutterHalfWidthCss: number;
  front: DomImagePageSpec;
  back: DomImagePageSpec | null;
  underPages: Array<{
    page: DomImagePageSpec;
    gutterSide?: "left" | "right" | null;
    gutterHalfWidthCss?: number;
  }>;
  paperBackColor: [number, number, number];
  bookCoverCurl?: BookCoverCurlSpec;
  drawDropShadow?: boolean;
}

export interface DomImageCurlFrameState {
  easedProgress: number;
  axisOffsetDev: number;
  radiusDev: number;
  tiltTan: number;
  coneStrength?: number;
  sweepT: number;
  shadowAlpha: number;
}

export interface DomImageCurlGlOverlay {
  prewarm: () => boolean;
  begin: (spec: DomImageCurlSessionSpec) => boolean;
  render: (frame: DomImageCurlFrameState) => void;
  end: () => void;
  dispose: () => void;
}

/**
 * Returns `true` when CSS `getComputedStyle(el).transform` represents no transform
 * or a pure axis-aligned positive translation/scale (safe to extract via bounding box).
 */
export function isAxisAlignedPositiveTransform(transformCss: string | null | undefined): boolean {
  const trimmed = (transformCss ?? "").trim();
  if (!trimmed || trimmed === "none") {
    return true;
  }
  const match = trimmed.match(/^matrix\(\s*([^)]+)\s*\)$/i);
  if (!match) {
    return false;
  }
  const parts = match[1].split(",").map((s) => Number(s.trim()));
  if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n))) {
    return false;
  }
  const [a, b, c, d] = parts;
  return Math.abs(b) < 1e-4 && Math.abs(c) < 1e-4 && a > 0 && d > 0;
}

/**
 * Parses a computed CSS color into normalized `[r, g, b]` when visibly opaque (`alpha > 0.01`),
 * or `null` when transparent/unset so callers can walk parent elements.
 */
export function parseCssOpaqueRgbColor(
  raw: string | null | undefined
): [number, number, number] | null {
  if (!raw || raw === "transparent") {
    return null;
  }
  const match = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!match) return null;
  const alpha = match[4] !== undefined ? Number(match[4]) : 1;
  if (!Number.isFinite(alpha) || alpha <= 0.01) {
    return null;
  }
  return [
    clamp01(Number(match[1]) / 255),
    clamp01(Number(match[2]) / 255),
    clamp01(Number(match[3]) / 255),
  ];
}

/** Walks `elements` in priority order and returns the first non-transparent RGB background color. */
export function resolveElementChainRgbColor(
  elements: Array<HTMLElement | null | undefined>
): [number, number, number] {
  if (typeof window === "undefined") return [1, 1, 1];
  for (const el of elements) {
    if (!el) continue;
    try {
      const win = el.ownerDocument?.defaultView ?? window;
      const parsed = parseCssOpaqueRgbColor(win.getComputedStyle(el).backgroundColor);
      if (parsed) return parsed;
    } catch {
      // Ignore detached or cross-realm style access errors.
    }
  }
  return [1, 1, 1];
}

/** Reads an element's resolved background color as normalized RGB (defaulting to paper white). */
export function resolveElementRgbColor(el: HTMLElement | null | undefined): [number, number, number] {
  return resolveElementChainRgbColor([el]);
}

/**
 * Creates a transient WebGL2 3D paper-curl overlay canvas for DOM image readers
 * (CBZ & Direct-Image Fixed-Layout EPUB). GPU textures exist only during an active curl.
 */
export function createDomImageCurlGlOverlay(): DomImageCurlGlOverlay {
  let canvas: HTMLCanvasElement | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let pipeline: PaperCurlGlPipeline | null = null;
  let maxTextureSize = 4096;
  let permanentlyDisabled = false;
  let disposed = false;

  interface ActiveSession {
    frontTex: WebGLTexture;
    backTex: WebGLTexture;
    underItems: Array<{
      tex: WebGLTexture;
      spec: DomImagePageSpec;
      gutterSide: "left" | "right" | null;
      gutterHalfWidthCss: number;
    }>;
    ownedTextures: WebGLTexture[];
    spec: DomImageCurlSessionSpec;
    devW: number;
    devH: number;
    scaleX: number;
    scaleY: number;
    radiusScale: number;
  }

  let activeSession: ActiveSession | null = null;

  function ensureGl(): boolean {
    if (disposed || permanentlyDisabled || typeof document === "undefined") return false;
    if (gl && pipeline && !gl.isContextLost()) return true;

    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "page-turn-gl-overlay";
      canvas.setAttribute("aria-hidden", "true");
      canvas.addEventListener("webglcontextlost", (ev) => {
        ev.preventDefault();
        releaseTransientTextures();
        pipeline = null;
        gl = null;
      });
    }

    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      permanentlyDisabled = true;
      return false;
    }
    if (gl.isContextLost()) {
      // Still lost: try again on the next curl once the browser restores the context.
      gl = null;
      pipeline = null;
      return false;
    }

    pipeline = createPaperCurlGlPipeline(gl);
    if (!pipeline) {
      // A GPU reset can land mid-compile and make shader/link checks fail even though
      // the shaders are fine. Only give up for the session when the context is still alive.
      if (!gl.isContextLost()) permanentlyDisabled = true;
      gl = null;
      return false;
    }

    maxTextureSize = Math.max(2048, Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096);
    return true;
  }

  function releaseTransientTextures(): void {
    if (activeSession && gl && !gl.isContextLost()) {
      for (const tex of activeSession.ownedTextures) {
        gl.deleteTexture(tex);
      }
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    activeSession = null;
  }

  function uploadDecodedImageTexture(
    img: CurlTextureSource,
    cacheMap: Map<CurlTextureSource, WebGLTexture>,
    owned: WebGLTexture[]
  ): WebGLTexture | null {
    const existing = cacheMap.get(img);
    if (existing) return existing;
    if (!gl) return null;

    // Inspect property presence rather than `instanceof` so cross-realm iframe elements work cleanly.
    const isImage = "naturalWidth" in img;
    const w = isImage ? img.naturalWidth : img.width;
    const h = isImage ? img.naturalHeight : img.height;
    if (w <= 0 || h <= 0 || w > maxTextureSize || h > maxTextureSize) {
      return null;
    }

    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    } catch {
      // Fallback via a temporary 2D canvas if a cross-realm iframe image fails direct upload.
      let uploadedViaCanvas = false;
      if (typeof document !== "undefined") {
        const tmp = document.createElement("canvas");
        tmp.width = w;
        tmp.height = h;
        const ctx = tmp.getContext("2d");
        if (ctx) {
          try {
            ctx.drawImage(img, 0, 0, w, h);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
            uploadedViaCanvas = true;
          } catch {
            uploadedViaCanvas = false;
          }
        }
        tmp.width = 1;
        tmp.height = 1;
      }
      if (!uploadedViaCanvas) {
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.deleteTexture(tex);
        return null;
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    cacheMap.set(img, tex);
    owned.push(tex);
    return tex;
  }

  function begin(spec: DomImageCurlSessionSpec): boolean {
    end();
    if (!ensureGl() || !gl || !canvas || !pipeline) return false;

    const safeCssW = Math.max(1, spec.cssWidth);
    const safeCssH = Math.max(1, spec.cssHeight);
    const safeDpr = Number.isFinite(spec.dpr) && spec.dpr > 0 ? spec.dpr : 1;
    const devW = Math.max(1, Math.round(safeCssW * safeDpr));
    const devH = Math.max(1, Math.round(safeCssH * safeDpr));
    if (devW > maxTextureSize || devH > maxTextureSize) {
      return false;
    }

    const uploadedMap = new Map<CurlTextureSource, WebGLTexture>();
    const ownedTextures: WebGLTexture[] = [];
    const frontTex = uploadDecodedImageTexture(spec.front.image, uploadedMap, ownedTextures);
    if (!frontTex) {
      for (const tex of ownedTextures) gl.deleteTexture(tex);
      return false;
    }

    let backTex = frontTex;
    if (spec.back) {
      const uploadedBack = uploadDecodedImageTexture(spec.back.image, uploadedMap, ownedTextures);
      if (!uploadedBack) {
        for (const tex of ownedTextures) gl.deleteTexture(tex);
        return false;
      }
      backTex = uploadedBack;
    }

    const underItems: ActiveSession["underItems"] = [];
    for (const item of spec.underPages) {
      const tex = uploadDecodedImageTexture(item.page.image, uploadedMap, ownedTextures);
      if (!tex) {
        for (const texToDel of ownedTextures) gl.deleteTexture(texToDel);
        return false;
      }
      underItems.push({
        tex,
        spec: item.page,
        gutterSide: item.gutterSide ?? null,
        gutterHalfWidthCss: item.gutterHalfWidthCss ?? 8,
      });
    }

    if (canvas.width !== devW) canvas.width = devW;
    if (canvas.height !== devH) canvas.height = devH;
    canvas.style.left = `${spec.leftCss}px`;
    canvas.style.top = `${spec.topCss}px`;
    canvas.style.width = `${safeCssW}px`;
    canvas.style.height = `${safeCssH}px`;
    canvas.hidden = false;
    if (canvas.parentElement !== spec.hostEl) {
      spec.hostEl.appendChild(canvas);
    }

    activeSession = {
      frontTex,
      backTex,
      underItems,
      ownedTextures,
      spec,
      devW,
      devH,
      scaleX: devW / safeCssW,
      scaleY: devH / safeCssH,
      radiusScale: Math.max(devW / safeCssW, devH / safeCssH),
    };
    return true;
  }

  function render(frame: DomImageCurlFrameState): void {
    const sess = activeSession;
    if (!sess || !gl || !pipeline || gl.isContextLost()) return;

    const { devW, devH, scaleX, scaleY, radiusScale, spec } = sess;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, devW, devH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(pipeline.quadVao);

    const coverGeom = spec.bookCoverCurl
      ? computeBookCoverCurlFrame(spec.bookCoverCurl, frame.easedProgress)
      : null;

    if (spec.drawDropShadow) {
      const shadowBoxes: BookCoverSlotBox[] = [];
      if (coverGeom) {
        shadowBoxes.push(coverGeom.deskFootprint);
      } else if (spec.isTwoPage && sess.underItems.length === 2) {
        const u0 = sess.underItems[0]!.spec;
        const u1 = sess.underItems[1]!.spec;
        if (Math.abs(u0.heightCss - u1.heightCss) <= 1) {
          const minX = Math.min(u0.xCss, u1.xCss);
          const minY = Math.min(u0.yCss, u1.yCss);
          const maxX = Math.max(u0.xCss + u0.widthCss, u1.xCss + u1.widthCss);
          const maxY = Math.max(u0.yCss + u0.heightCss, u1.yCss + u1.heightCss);
          shadowBoxes.push({
            x: minX,
            y: minY,
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
            radii: [4, 4, 4, 4],
          });
        } else {
          shadowBoxes.push(
            { x: u0.xCss, y: u0.yCss, width: u0.widthCss, height: u0.heightCss, radii: u0.radiiCss },
            { x: u1.xCss, y: u1.yCss, width: u1.widthCss, height: u1.heightCss, radii: u1.radiiCss }
          );
        }
      } else {
        for (const under of sess.underItems) {
          const p = under.spec;
          shadowBoxes.push({
            x: p.xCss,
            y: p.yCss,
            width: p.widthCss,
            height: p.heightCss,
            radii: p.radiiCss,
          });
        }
      }

      if (shadowBoxes.length > 0) {
        const shadowSigma = 10 * radiusScale;
        const shadowOffsetY = 4 * scaleY;
        const shadowMargin = Math.ceil(shadowSigma * 3.1);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(pipeline.dropShadowProgram);
        gl.uniform2f(pipeline.dropShadowCanvasSizeLoc, devW, devH);
        gl.uniform4f(pipeline.dropShadowUvRectLoc, 0, 0, 1, 1);
        gl.uniform1f(pipeline.dropShadowSigmaLoc, shadowSigma);
        gl.uniform1f(pipeline.dropShadowMaxAlphaLoc, 0.18);

        for (const box of shadowBoxes) {
          const bx = box.x * scaleX;
          const by = box.y * scaleY;
          const bw = box.width * scaleX;
          const bh = box.height * scaleY;
          const r0 = box.radii[0] * radiusScale;
          const r1 = box.radii[1] * radiusScale;
          const r2 = box.radii[2] * radiusScale;
          const r3 = box.radii[3] * radiusScale;
          const strips = computeGlShadowBorderStrips(
            bx,
            by,
            bw,
            bh,
            shadowMargin,
            shadowOffsetY,
            devW,
            devH,
            Math.ceil(Math.max(r0, r1, r2, r3)) + 1
          );
          if (strips.length === 0) continue;
          gl.uniform4f(pipeline.dropShadowBoxRectLoc, bx, by + shadowOffsetY, bw, bh);
          gl.uniform4f(pipeline.dropShadowRadiiLoc, r0, r1, r2, r3);
          for (const strip of strips) {
            gl.uniform4f(pipeline.dropShadowQuadRectLoc, strip.x, strip.y, strip.w, strip.h);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
        }
      }
    }

    // Draw resting outgoing half (or outgoing page underneath backward uncurl) so incoming under-pages stay concealed.
    if (coverGeom && sess.underItems.length > 0) {
      const under = sess.underItems[0]!;
      const p = under.spec;
      const sx = coverGeom.underRect[0] * scaleX;
      const sy = coverGeom.underRect[1] * scaleY;
      const sw = coverGeom.underRect[2] * scaleX;
      const sh = coverGeom.underRect[3] * scaleY;
      const uvSub = p.uvRect ?? { x: 0, y: 0, w: 1, h: 1 };
      const bg = p.bgColor ?? [1, 1, 1];
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(pipeline.flatProgram);
      gl.uniform2f(pipeline.flatCanvasSizeLoc, devW, devH);
      gl.uniform1i(pipeline.flatTexLoc, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, under.tex);
      gl.uniform4f(pipeline.flatQuadRectLoc, sx, sy, sw, sh);
      gl.uniform4f(pipeline.flatUvRectLoc, 0, 0, 1, 1);
      gl.uniform4f(pipeline.flatClipRectLoc, sx, sy, sw, sh);
      gl.uniform4f(
        pipeline.flatRadiiLoc,
        coverGeom.underRadii[0] * radiusScale,
        coverGeom.underRadii[1] * radiusScale,
        coverGeom.underRadii[2] * radiusScale,
        coverGeom.underRadii[3] * radiusScale
      );
      gl.uniform4f(pipeline.flatUvSubRectLoc, uvSub.x, uvSub.y, uvSub.w, uvSub.h);
      gl.uniform3f(pipeline.flatBgColorLoc, bg[0], bg[1], bg[2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (coverGeom.underGutterSide && coverGeom.gutterHalfWidthCss > 0 && coverGeom.gutterOpacity > 0.002) {
        const gCss = Math.min(coverGeom.gutterHalfWidthCss, coverGeom.underRect[2]);
        if (gCss > 0) {
          const gx =
            (coverGeom.underGutterSide === "left"
              ? coverGeom.underRect[0] + coverGeom.underRect[2] - gCss
              : coverGeom.underRect[0]) * scaleX;
          const gy = coverGeom.underRect[1] * scaleY;
          const gw = gCss * scaleX;
          const gh = coverGeom.underRect[3] * scaleY;
          const seamSign = coverGeom.underGutterSide === "left" ? 1.0 : -1.0;
          gl.useProgram(pipeline.gutterProgram);
          gl.uniform2f(pipeline.gutterCanvasSizeLoc, devW, devH);
          gl.uniform4f(pipeline.gutterQuadRectLoc, gx, gy, gw, gh);
          gl.uniform4f(pipeline.gutterUvRectLoc, 0, 0, 1, 1);
          gl.uniform1f(pipeline.gutterSeamSideLoc, seamSign * coverGeom.gutterOpacity);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    } else if (sess.underItems.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(pipeline.flatProgram);
      gl.uniform2f(pipeline.flatCanvasSizeLoc, devW, devH);
      gl.uniform1i(pipeline.flatTexLoc, 0);
      gl.activeTexture(gl.TEXTURE0);

      for (const under of sess.underItems) {
        const p = under.spec;
        const sx = p.xCss * scaleX;
        const sy = p.yCss * scaleY;
        const sw = p.widthCss * scaleX;
        const sh = p.heightCss * scaleY;
        const uvSub = p.uvRect ?? { x: 0, y: 0, w: 1, h: 1 };
        const bg = p.bgColor ?? [1, 1, 1];
        gl.bindTexture(gl.TEXTURE_2D, under.tex);
        gl.uniform4f(pipeline.flatQuadRectLoc, sx, sy, sw, sh);
        gl.uniform4f(pipeline.flatUvRectLoc, 0, 0, 1, 1);
        gl.uniform4f(pipeline.flatClipRectLoc, sx, sy, sw, sh);
        gl.uniform4f(
          pipeline.flatRadiiLoc,
          p.radiiCss[0] * radiusScale,
          p.radiiCss[1] * radiusScale,
          p.radiiCss[2] * radiusScale,
          p.radiiCss[3] * radiusScale
        );
        gl.uniform4f(pipeline.flatUvSubRectLoc, uvSub.x, uvSub.y, uvSub.w, uvSub.h);
        gl.uniform3f(pipeline.flatBgColorLoc, bg[0], bg[1], bg[2]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      gl.useProgram(pipeline.gutterProgram);
      gl.uniform2f(pipeline.gutterCanvasSizeLoc, devW, devH);
      for (const under of sess.underItems) {
        if (!under.gutterSide || under.gutterHalfWidthCss <= 0) continue;
        const p = under.spec;
        const gCss = Math.min(under.gutterHalfWidthCss, p.widthCss);
        if (gCss <= 0) continue;
        const gx = (under.gutterSide === "left" ? p.xCss + p.widthCss - gCss : p.xCss) * scaleX;
        const gy = p.yCss * scaleY;
        const gw = gCss * scaleX;
        const gh = p.heightCss * scaleY;
        gl.uniform4f(pipeline.gutterQuadRectLoc, gx, gy, gw, gh);
        gl.uniform4f(pipeline.gutterUvRectLoc, 0, 0, 1, 1);
        gl.uniform1f(pipeline.gutterSeamSideLoc, under.gutterSide === "left" ? 1.0 : -1.0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    const frontSpec = spec.front;
    const backSpec = spec.back ?? spec.front;
    const turningRightToLeft = spec.visualDirection === 1;
    const frontRect: [number, number, number, number] = coverGeom
      ? [
          coverGeom.frontRect[0] * scaleX,
          coverGeom.frontRect[1] * scaleY,
          coverGeom.frontRect[2] * scaleX,
          coverGeom.frontRect[3] * scaleY,
        ]
      : [
          frontSpec.xCss * scaleX,
          frontSpec.yCss * scaleY,
          frontSpec.widthCss * scaleX,
          frontSpec.heightCss * scaleY,
        ];
    const backRect: [number, number, number, number] = coverGeom
      ? [
          coverGeom.backRect[0] * scaleX,
          coverGeom.backRect[1] * scaleY,
          coverGeom.backRect[2] * scaleX,
          coverGeom.backRect[3] * scaleY,
        ]
      : [
          backSpec.xCss * scaleX,
          backSpec.yCss * scaleY,
          backSpec.widthCss * scaleX,
          backSpec.heightCss * scaleY,
        ];
    const frontRadiiSrc = coverGeom ? coverGeom.frontRadii : frontSpec.radiiCss;
    const backRadiiSrc = coverGeom ? coverGeom.backRadii : backSpec.radiiCss;
    const spineX = coverGeom
      ? coverGeom.spineX * scaleX
      : turningRightToLeft
        ? frontRect[0]
        : frontRect[0] + frontRect[2];

    drawPaperCurlPass(gl, pipeline, {
      devW,
      devH,
      clipDevW: devW,
      clipDevH: devH,
      frontRect,
      backRect,
      frontRadii: [
        frontRadiiSrc[0] * radiusScale,
        frontRadiiSrc[1] * radiusScale,
        frontRadiiSrc[2] * radiusScale,
        frontRadiiSrc[3] * radiusScale,
      ],
      backRadii: [
        backRadiiSrc[0] * radiusScale,
        backRadiiSrc[1] * radiusScale,
        backRadiiSrc[2] * radiusScale,
        backRadiiSrc[3] * radiusScale,
      ],
      frontTex: sess.frontTex,
      backTex: sess.backTex,
      frontUvRect: frontSpec.uvRect,
      backUvRect: backSpec.uvRect,
      frontBgColor: frontSpec.bgColor,
      backBgColor: backSpec.bgColor,
      spineX,
      axisOffset: frame.axisOffsetDev,
      radius: frame.radiusDev,
      tiltTan: frame.tiltTan,
      coneStrength: frame.coneStrength,
      visualDirection: spec.visualDirection,
      isTwoPage: spec.isTwoPage,
      uncurlIncoming: spec.uncurlIncoming,
      sweepT: frame.sweepT,
      shadowAlpha: frame.shadowAlpha,
      shadowSides: coverGeom?.shadowSides,
      paperBackColor: spec.paperBackColor,
      gutterHalfWidthDev: coverGeom
        ? coverGeom.gutterHalfWidthCss * radiusScale
        : spec.isTwoPage
          ? spec.gutterHalfWidthCss * radiusScale
          : 0,
      gutterOpacity: coverGeom ? coverGeom.gutterOpacity : 1,
    });

    gl.disable(gl.BLEND);
  }

  function end(): void {
    releaseTransientTextures();
    if (canvas) {
      canvas.hidden = true;
    }
  }

  function dispose(): void {
    if (disposed) return;
    end();
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
      canvas.remove();
    }
    disposed = true;
    if (gl && !gl.isContextLost()) {
      destroyPaperCurlGlPipeline(gl, pipeline);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    pipeline = null;
    gl = null;
    canvas = null;
  }

  function prewarm(): boolean {
    const ok = ensureGl();
    if (canvas && !activeSession) {
      canvas.hidden = true;
    }
    return ok;
  }

  return {
    prewarm,
    begin,
    render,
    end,
    dispose,
  };
}

export interface CapturedSpreadGlSpecs {
  isSpread: boolean;
  hasGutter: boolean;
  left: DomImagePageSpec | null;
  right: DomImagePageSpec | null;
  center: DomImagePageSpec | null;
}

export interface PreparedSpreadCurlSession {
  session: DomImageCurlSessionSpec;
  renderAt: (
    overlay: DomImageCurlGlOverlay,
    easedT: number,
    pointerYFraction?: number,
    tiltTanOverride?: number,
    coneStrengthOverride?: number
  ) => void;
}

export interface HostViewportSizeInput {
  rectWidth: number;
  rectHeight: number;
  clientLeft: number;
  clientTop: number;
  clientWidth: number;
  clientHeight: number;
}

/**
 * Resolves the fractional CSS viewport size inside scrollbars so WebGL2 overlays align
 * subpixel-accurately with `getBoundingClientRect()` rects at 125%/150%/175% DPI scaling.
 */
export function resolveOverlayViewportSize(
  input: HostViewportSizeInput
): { width: number; height: number } {
  const innerRectW = input.rectWidth - input.clientLeft * 2;
  const innerRectH = input.rectHeight - input.clientTop * 2;
  const width =
    innerRectW > 0 && Math.abs(innerRectW - input.clientWidth) < 2
      ? innerRectW
      : Math.max(1, input.clientWidth);
  const height =
    innerRectH > 0 && Math.abs(innerRectH - input.clientHeight) < 2
      ? innerRectH
      : Math.max(1, input.clientHeight);
  return { width, height };
}

export interface SpreadCurlRoles {
  isTwoPage: boolean;
  uncurlIncoming: boolean;
  front: DomImagePageSpec;
  back: DomImagePageSpec | null;
  underPages: DomImageCurlSessionSpec["underPages"];
  bookCoverCurl?: BookCoverCurlSpec;
}

function toBookCoverSlotBox(page: DomImagePageSpec): BookCoverSlotBox {
  return {
    x: page.xCss,
    y: page.yCss,
    width: page.widthCss,
    height: page.heightCss,
    radii: page.radiiCss,
  };
}

/**
 * Resolves front, back, and full flat under-page layers so WebGL2 paints both left and right
 * halves cleanly (including centered book-opening and book-closing curls) while the underlying DOM spread stays hidden until settle.
 */
export function resolveSpreadCurlRoles(options: {
  outgoing: CapturedSpreadGlSpecs;
  incoming: CapturedSpreadGlSpecs;
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  soloIsLandscape?: boolean;
  gutterHalfWidthCss?: number;
}): SpreadCurlRoles | null {
  const { outgoing, incoming, visualDirection, turnDirection, soloIsLandscape } = options;
  const gutterHalfWidthCss = options.gutterHalfWidthCss ?? 8;
  const turningRightToLeft = visualDirection === 1;
  const isTwoPage =
    outgoing.isSpread &&
    incoming.isSpread &&
    Boolean(outgoing.left && outgoing.right && incoming.left && incoming.right);
  const uncurlIncoming = !isTwoPage && turnDirection < 0;

  if (isTwoPage) {
    return {
      isTwoPage: true,
      uncurlIncoming: false,
      front: turningRightToLeft ? outgoing.right! : outgoing.left!,
      back: turningRightToLeft ? incoming.left! : incoming.right!,
      underPages: turningRightToLeft
        ? [
            { page: outgoing.left!, gutterSide: outgoing.hasGutter ? "left" : null },
            { page: incoming.right!, gutterSide: incoming.hasGutter ? "right" : null },
          ]
        : [
            { page: incoming.left!, gutterSide: incoming.hasGutter ? "left" : null },
            { page: outgoing.right!, gutterSide: outgoing.hasGutter ? "right" : null },
          ],
    };
  }

  if (!outgoing.isSpread && outgoing.center && incoming.isSpread && incoming.left && incoming.right) {
    const bookCoverCurl = buildBookCoverCurlSpec(
      [toBookCoverSlotBox(outgoing.center)],
      [toBookCoverSlotBox(incoming.left), toBookCoverSlotBox(incoming.right)],
      visualDirection,
      incoming.hasGutter,
      gutterHalfWidthCss,
      soloIsLandscape
    );
    if (bookCoverCurl) {
      return {
        isTwoPage: true,
        uncurlIncoming: false,
        front: outgoing.center,
        back: turningRightToLeft ? incoming.left : incoming.right,
        underPages: [
          turningRightToLeft
            ? { page: incoming.right, gutterSide: incoming.hasGutter ? "right" : null }
            : { page: incoming.left, gutterSide: incoming.hasGutter ? "left" : null },
        ],
        bookCoverCurl,
      };
    }
  }

  if (outgoing.isSpread && outgoing.left && outgoing.right && !incoming.isSpread && incoming.center) {
    const bookCoverCurl = buildBookCoverCurlSpec(
      [toBookCoverSlotBox(outgoing.left), toBookCoverSlotBox(outgoing.right)],
      [toBookCoverSlotBox(incoming.center)],
      visualDirection,
      outgoing.hasGutter,
      gutterHalfWidthCss,
      soloIsLandscape
    );
    if (bookCoverCurl) {
      return {
        isTwoPage: true,
        uncurlIncoming: false,
        front: turningRightToLeft ? outgoing.right : outgoing.left,
        back: incoming.center,
        underPages: [
          turningRightToLeft
            ? { page: outgoing.left, gutterSide: outgoing.hasGutter ? "left" : null }
            : { page: outgoing.right, gutterSide: outgoing.hasGutter ? "right" : null },
        ],
        bookCoverCurl,
      };
    }
  }

  if (!outgoing.isSpread && outgoing.center && !incoming.isSpread && incoming.center) {
    const bookCoverCurl = buildBookCoverCurlSpec(
      [toBookCoverSlotBox(outgoing.center)],
      [toBookCoverSlotBox(incoming.center)],
      visualDirection,
      false,
      0,
      soloIsLandscape
    );
    if (bookCoverCurl) {
      if (bookCoverCurl.virtualSplitSpread === "to") {
        const halfBack: DomImagePageSpec = {
          ...incoming.center,
          xCss: bookCoverCurl.pairLeft.x,
          widthCss: bookCoverCurl.pairLeft.width,
          uvRect: composeGlUvHalf(
            incoming.center.uvRect,
            turningRightToLeft ? "left" : "right"
          ),
          ...(turningRightToLeft
            ? {}
            : {
                xCss: bookCoverCurl.pairRight.x,
                widthCss: bookCoverCurl.pairRight.width,
              }),
        };
        const halfUnder: DomImagePageSpec = {
          ...incoming.center,
          xCss: turningRightToLeft ? bookCoverCurl.pairRight.x : bookCoverCurl.pairLeft.x,
          widthCss: turningRightToLeft
            ? bookCoverCurl.pairRight.width
            : bookCoverCurl.pairLeft.width,
          uvRect: composeGlUvHalf(
            incoming.center.uvRect,
            turningRightToLeft ? "right" : "left"
          ),
        };
        return {
          isTwoPage: true,
          uncurlIncoming: false,
          front: outgoing.center,
          back: halfBack,
          underPages: [{ page: halfUnder, gutterSide: null }],
          bookCoverCurl,
        };
      }
      if (bookCoverCurl.virtualSplitSpread === "from") {
        const halfFront: DomImagePageSpec = {
          ...outgoing.center,
          xCss: turningRightToLeft ? bookCoverCurl.pairRight.x : bookCoverCurl.pairLeft.x,
          widthCss: turningRightToLeft
            ? bookCoverCurl.pairRight.width
            : bookCoverCurl.pairLeft.width,
          uvRect: composeGlUvHalf(
            outgoing.center.uvRect,
            turningRightToLeft ? "right" : "left"
          ),
        };
        const halfUnder: DomImagePageSpec = {
          ...outgoing.center,
          xCss: turningRightToLeft ? bookCoverCurl.pairLeft.x : bookCoverCurl.pairRight.x,
          widthCss: turningRightToLeft
            ? bookCoverCurl.pairLeft.width
            : bookCoverCurl.pairRight.width,
          uvRect: composeGlUvHalf(
            outgoing.center.uvRect,
            turningRightToLeft ? "left" : "right"
          ),
        };
        return {
          isTwoPage: true,
          uncurlIncoming: false,
          front: halfFront,
          back: incoming.center,
          underPages: [{ page: halfUnder, gutterSide: null }],
          bookCoverCurl,
        };
      }
    }
  }

  if (uncurlIncoming) {
    if (!incoming.center) return null;
    if (outgoing.isSpread && outgoing.left && outgoing.right) {
      return {
        isTwoPage: false,
        uncurlIncoming: true,
        front: incoming.center,
        back: null,
        underPages: [
          { page: outgoing.left, gutterSide: outgoing.hasGutter ? "left" : null },
          { page: outgoing.right, gutterSide: outgoing.hasGutter ? "right" : null },
        ],
      };
    }
    if (!outgoing.center) return null;
    return {
      isTwoPage: false,
      uncurlIncoming: true,
      front: incoming.center,
      back: null,
      underPages: [{ page: outgoing.center, gutterSide: null }],
    };
  }

  if (!outgoing.center) return null;
  let underPages: DomImageCurlSessionSpec["underPages"];
  if (incoming.isSpread && incoming.left && incoming.right) {
    underPages = [
      { page: incoming.left, gutterSide: incoming.hasGutter ? "left" : null },
      { page: incoming.right, gutterSide: incoming.hasGutter ? "right" : null },
    ];
  } else if (incoming.center) {
    underPages = [{ page: incoming.center, gutterSide: null }];
  } else {
    return null;
  }

  return {
    isTwoPage: false,
    uncurlIncoming: false,
    front: outgoing.center,
    back: null,
    underPages,
  };
}

/**
 * Maps captured outgoing/incoming spread specs (single, two-page, LTR/RTL, backward uncurl)
 * into a ready `DomImageCurlSessionSpec` + frame driver shared by CBZ and FXL EPUB.
 * Returns `null` when a 2-page<->1-page mismatch cannot be uncurled as a single sheet.
 */
export function prepareSpreadCurlSession(options: {
  hostEl: HTMLElement;
  dpr: number;
  outgoing: CapturedSpreadGlSpecs;
  incoming: CapturedSpreadGlSpecs;
  visualDirection: 1 | -1;
  turnDirection: 1 | -1;
  paperBackColor: [number, number, number];
  soloIsLandscape?: boolean;
  drawDropShadow?: boolean;
}): PreparedSpreadCurlSession | null {
  const {
    hostEl,
    dpr,
    outgoing,
    incoming,
    visualDirection,
    turnDirection,
    paperBackColor,
    soloIsLandscape,
    drawDropShadow,
  } = options;
  const hostRect = hostEl.getBoundingClientRect();
  const { width: cssWidth, height: cssHeight } = resolveOverlayViewportSize({
    rectWidth: hostRect.width,
    rectHeight: hostRect.height,
    clientLeft: hostEl.clientLeft,
    clientTop: hostEl.clientTop,
    clientWidth: hostEl.clientWidth,
    clientHeight: hostEl.clientHeight,
  });
  const maxScrollLeft = Math.max(0, hostEl.scrollWidth - cssWidth);
  const maxScrollTop = Math.max(0, hostEl.scrollHeight - cssHeight);
  const leftCss = Math.max(0, Math.min(hostEl.scrollLeft, maxScrollLeft));
  const topCss = Math.max(0, Math.min(hostEl.scrollTop, maxScrollTop));

  const roles = resolveSpreadCurlRoles({
    outgoing,
    incoming,
    visualDirection,
    turnDirection,
    soloIsLandscape,
  });
  if (!roles) return null;

  const { isTwoPage, uncurlIncoming, front, back, underPages, bookCoverCurl } = roles;

  const session: DomImageCurlSessionSpec = {
    hostEl,
    cssWidth,
    cssHeight,
    leftCss,
    topCss,
    dpr,
    visualDirection,
    turnDirection,
    isTwoPage,
    uncurlIncoming,
    gutterHalfWidthCss:
      isTwoPage && (outgoing.hasGutter || incoming.hasGutter) ? 8 : 0,
    front,
    back,
    underPages,
    paperBackColor,
    bookCoverCurl,
    drawDropShadow,
  };

  return {
    session,
    renderAt: (
      overlay: DomImageCurlGlOverlay,
      easedT: number,
      pointerYFraction?: number,
      tiltTanOverride?: number,
      coneStrengthOverride?: number
    ) => {
      const geom = bookCoverCurl ? computeBookCoverCurlFrame(bookCoverCurl, easedT) : null;
      const fwDev = Math.max(1, (geom ? geom.frontRect[2] : front.widthCss) * dpr);
      const fhDev = Math.max(1, (geom ? geom.frontRect[3] : front.heightCss) * dpr);
      const cyl = computeCurlCylinderState({
        easedT,
        visualDirection,
        turnDirection,
        isTwoPage,
        width: fwDev,
        height: fhDev,
        pointerYFraction,
      });
      const axisOffsetDev = isTwoPage ? fwDev * (1 - cyl.sweepT) : cyl.axisX;
      const tiltTan =
        typeof tiltTanOverride === "number" && Number.isFinite(tiltTanOverride)
          ? tiltTanOverride
          : Math.abs(Math.tan(cyl.tiltRad));
      const coneStrength =
        typeof coneStrengthOverride === "number" && Number.isFinite(coneStrengthOverride)
          ? coneStrengthOverride
          : 0.45;
      overlay.render({
        easedProgress: easedT,
        axisOffsetDev,
        radiusDev: cyl.radius,
        tiltTan,
        coneStrength,
        sweepT: cyl.sweepT,
        shadowAlpha: cyl.shadowAlpha,
      });
    },
  };
}

/**
 * Aligns an absolutely positioned `.page-turn-outgoing` clone inside `hostEl`
 * directly over `incomingEl`'s measured rect so Slide/DOM transitions never shift vertically or horizontally.
 */
export function alignOutgoingDomStageToIncoming(
  hostEl: HTMLElement,
  outgoingEl: HTMLElement,
  incomingEl: HTMLElement,
  outWidth: number,
  outHeight: number
): void {
  const hostRect = hostEl.getBoundingClientRect();
  const inRect = incomingEl.getBoundingClientRect();
  const leftPx = inRect.left - hostRect.left + (inRect.width - outWidth) * 0.5;
  const topPx = inRect.top - hostRect.top + (inRect.height - outHeight) * 0.5;
  outgoingEl.style.setProperty("--turn-left", `${leftPx.toFixed(2)}px`);
  outgoingEl.style.setProperty("--turn-top", `${topPx.toFixed(2)}px`);
}
