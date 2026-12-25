import type { MonolithBlock } from './monolithBuilder';

const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute float aShadeBias;

uniform mat4 uModelView;
uniform mat4 uProjection;
uniform mat3 uNormalMatrix;

varying vec3 vNormal;
varying float vDepth;
varying float vWorldUp;
varying float vShadeBias;

void main() {
  vec4 mvPos = uModelView * vec4(aPosition, 1.0);
  vNormal = normalize(uNormalMatrix * aNormal);
  vDepth = -mvPos.z;
  vWorldUp = aNormal.y;
  vShadeBias = aShadeBias;
  gl_Position = uProjection * mvPos;
}
`;

const FRAGMENT_SHADER = `
precision mediump float;

uniform float uAudioLift;

varying vec3 vNormal;
varying float vDepth;
varying float vWorldUp;
varying float vShadeBias;

void main() {
  vec3 n = normalize(vNormal);

  // Key directional light from upper-front-left (matches Doom Loop brutalist renders)
  vec3 keyDir = normalize(vec3(-0.38, 0.84, 0.42));
  vec3 fillDir = normalize(vec3(0.65, -0.15, 0.55));

  float key = max(dot(n, keyDir), 0.0);
  float fill = max(dot(n, fillDir), 0.0);
  float topMask = clamp(vWorldUp, 0.0, 1.0);

  // Brutalist muted sage-teal tops, cool slate sides, deep charcoal shadow faces
  vec3 shadowCol = vec3(0.118, 0.136, 0.136);
  vec3 sideCol   = vec3(0.215, 0.255, 0.252);
  vec3 topCol    = vec3(0.305, 0.395, 0.382);

  vec3 col = mix(shadowCol, sideCol, key * 0.78 + fill * 0.22);
  col = mix(col, topCol, topMask * (0.55 + key * 0.45));

  // Subtle per-block tonal variation & gentle audio presence lift
  col += vec3(0.018, 0.028, 0.026) * vShadeBias;
  col += vec3(0.018, 0.042, 0.038) * uAudioLift * (0.35 + topMask * 0.65);

  // Gentle depth fog into #121212 background for atmospheric 3D separation
  vec3 bgCol = vec3(0.0706, 0.0706, 0.0706);
  float fog = smoothstep(7.0, 14.5, vDepth);
  col = mix(col, bgCol, fog * 0.72);

  gl_FragColor = vec4(col, 1.0);
}
`;

// 6 faces * 2 triangles * 3 vertices = 36 vertices per box
// Each vertex: [px, py, pz, nx, ny, nz, shadeBias] (7 floats)
const FLOATS_PER_VERTEX = 7;
const VERTS_PER_BOX = 36;

const FACE_DEFS: {
  normal: [number, number, number];
  corners: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
}[] = [
  // +Z front
  {
    normal: [0, 0, 1],
    corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
  },
  // -Z back
  {
    normal: [0, 0, -1],
    corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]],
  },
  // +Y top
  {
    normal: [0, 1, 0],
    corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]],
  },
  // -Y bottom
  {
    normal: [0, -1, 0],
    corners: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
  },
  // +X right
  {
    normal: [1, 0, 0],
    corners: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]],
  },
  // -X left
  {
    normal: [-1, 0, 0],
    corners: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]],
  },
];

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function makePerspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function buildModelViewAndNormal(
  yaw: number,
  pitch: number,
  camDist: number
): { modelView: Float32Array; normalMatrix: Float32Array } {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // R = Rx(pitch) * Ry(yaw), translated by (0, 0, -camDist)
  // Column-major 4x4 for WebGL
  const m00 = cy;
  const m01 = sp * sy;
  const m02 = -cp * sy;

  const m10 = 0;
  const m11 = cp;
  const m12 = sp;

  const m20 = sy;
  const m21 = -sp * cy;
  const m22 = cp * cy;

  const modelView = new Float32Array([
    m00, m01, m02, 0,
    m10, m11, m12, 0,
    m20, m21, m22, 0,
    0, 0, -camDist, 1,
  ]);

  const normalMatrix = new Float32Array([
    m00, m01, m02,
    m10, m11, m12,
    m20, m21, m22,
  ]);

  return { modelView, normalMatrix };
}

export class MonolithScene {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private vbo: WebGLBuffer;
  private vertexCount = 0;

  private aPosition: number;
  private aNormal: number;
  private aShadeBias: number;
  private uModelView: WebGLUniformLocation | null;
  private uProjection: WebGLUniformLocation | null;
  private uNormalMatrix: WebGLUniformLocation | null;
  private uAudioLift: WebGLUniformLocation | null;

  private aspect = 1;

  private constructor(gl: WebGLRenderingContext, program: WebGLProgram, vbo: WebGLBuffer) {
    this.gl = gl;
    this.program = program;
    this.vbo = vbo;

    this.aPosition = gl.getAttribLocation(program, 'aPosition');
    this.aNormal = gl.getAttribLocation(program, 'aNormal');
    this.aShadeBias = gl.getAttribLocation(program, 'aShadeBias');
    this.uModelView = gl.getUniformLocation(program, 'uModelView');
    this.uProjection = gl.getUniformLocation(program, 'uProjection');
    this.uNormalMatrix = gl.getUniformLocation(program, 'uNormalMatrix');
    this.uAudioLift = gl.getUniformLocation(program, 'uAudioLift');

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(0.0706, 0.0706, 0.0706, 1.0);
  }

  public static create(canvas: HTMLCanvasElement): MonolithScene | null {
    const gl = canvas.getContext('webgl', {
      antialias: true,
      alpha: false,
      depth: true,
      powerPreference: 'low-power',
    });
    if (!gl) return null;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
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
      gl.deleteProgram(program);
      return null;
    }

    const vbo = gl.createBuffer();
    if (!vbo) {
      gl.deleteProgram(program);
      return null;
    }

    return new MonolithScene(gl, program, vbo);
  }

  public setGeometry(blocks: MonolithBlock[]) {
    const gl = this.gl;
    const data = new Float32Array(blocks.length * VERTS_PER_BOX * FLOATS_PER_VERTEX);
    let offset = 0;

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const hw = b.w * 0.5;
      const hh = b.h * 0.5;
      const hd = b.d * 0.5;

      for (let f = 0; f < FACE_DEFS.length; f++) {
        const face = FACE_DEFS[f];
        const [nx, ny, nz] = face.normal;
        const c = face.corners;
        // Two triangles: (0, 1, 2) and (0, 2, 3)
        const triOrder = [0, 1, 2, 0, 2, 3];
        for (let t = 0; t < 6; t++) {
          const corner = c[triOrder[t]];
          data[offset++] = b.x + corner[0] * hw;
          data[offset++] = b.y + corner[1] * hh;
          data[offset++] = b.z + corner[2] * hd;
          data[offset++] = nx;
          data[offset++] = ny;
          data[offset++] = nz;
          data[offset++] = b.shadeBias;
        }
      }
    }

    this.vertexCount = blocks.length * VERTS_PER_BOX;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  }

  public resize(pixelWidth: number, pixelHeight: number) {
    this.gl.viewport(0, 0, pixelWidth, pixelHeight);
    this.aspect = Math.max(0.1, pixelWidth / Math.max(1, pixelHeight));
  }

  public clearOnly() {
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  public render(yaw: number, audioLift: number) {
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.vertexCount === 0) return;

    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);

    const stride = FLOATS_PER_VERTEX * 4;
    if (this.aPosition >= 0) {
      gl.enableVertexAttribArray(this.aPosition);
      gl.vertexAttribPointer(this.aPosition, 3, gl.FLOAT, false, stride, 0);
    }
    if (this.aNormal >= 0) {
      gl.enableVertexAttribArray(this.aNormal);
      gl.vertexAttribPointer(this.aNormal, 3, gl.FLOAT, false, stride, 12);
    }
    if (this.aShadeBias >= 0) {
      gl.enableVertexAttribArray(this.aShadeBias);
      gl.vertexAttribPointer(this.aShadeBias, 1, gl.FLOAT, false, stride, 24);
    }

    // Pull camera slightly back on narrow portrait screens so the sculpture stays nicely framed
    const camDist = this.aspect < 1 ? 8.6 / Math.max(0.55, this.aspect) : 8.6;
    const projection = makePerspective((36 * Math.PI) / 180, this.aspect, 0.5, 40.0);
    // Elevated brutalist 3/4 pitch (~33 deg) while rotating smoothly around Y
    const { modelView, normalMatrix } = buildModelViewAndNormal(yaw, 0.58, camDist);

    gl.uniformMatrix4fv(this.uProjection, false, projection);
    gl.uniformMatrix4fv(this.uModelView, false, modelView);
    gl.uniformMatrix3fv(this.uNormalMatrix, false, normalMatrix);
    gl.uniform1f(this.uAudioLift, audioLift);

    gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
  }

  public dispose() {
    const gl = this.gl;
    gl.deleteBuffer(this.vbo);
    gl.deleteProgram(this.program);
  }
}
