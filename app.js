import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { contours as d3Contours } from "./vendor/d3/d3-contour.js";
import { feature as topojsonFeature, mesh as topojsonMesh } from "./vendor/topojson/topojson-client.js";

const LON_MIN = 60;
const LON_MAX = 150;
const LAT_MIN = 15;
const LAT_MAX = 60;
const LON0 = 105;
const LAT0 = 37.5;
const METERS_PER_DEGREE = 111_000;
const WORLD_SCALE = 1 / 42_000;
const Z_SCALE = 1 / 8_000;
const DEFAULT_LEVELS = [1000, 925, 850, 700, 500, 200];
const SURFACE_LEVEL = "surface";
const ENABLE_ONLINE_DEM_FALLBACK = false;
const ONLINE_DEM_ZOOM = 5;
const LOCAL_DATA_TIMEOUT_MS = 6000;
const ONLINE_DEM_TIMEOUT_MS = 14000;
const COUNTRY_BOUNDARY_URL = "data/countries-50m.json";
const SATELLITE_TEXTURE_URL = "data/east_asia_satellite.jpg";
const PRESSURE_RENDER_NX = 240;
const PRESSURE_RENDER_NY = 130;
const TOP_DOWN_VIEW_HEIGHT = 470;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const levelColors = {
  surface: 0x73d2ff,
  1000: 0x73d2ff,
  925: 0x73d2ff,
  850: 0x73d2ff,
  700: 0x73d2ff,
  500: 0x73d2ff,
  200: 0x73d2ff
};

const state = {
  scene: null,
  camera: null,
  perspectiveCamera: null,
  topDownCamera: null,
  renderer: null,
  labelRenderer: null,
  controls: null,
  terrainData: null,
  pressureData: null,
  precomputedPressureGeometry: null,
  pressureRenderGridCache: new Map(),
  monthlyClimatology: null,
  currentMonth: 3,
  terrainMesh: null,
  terrainWireframe: null,
  terrainPhotoTexture: null,
  terrainPhotoSource: "Hypsometric DEM colors",
  referenceGroup: null,
  countryBoundaryGroup: null,
  countryBoundaryGeojson: null,
  countryLandFeatures: null,
  landMaskCache: new Map(),
  displayTerrainSampleCache: new Map(),
  countryBoundaryColor: "#193e87",
  countryBoundaryWidth: 1.8,
  windGroups: new Map(),
  windParticleTexture: null,
  pressureMeshes: new Map(),
  pressureContourGroups: new Map(),
  intersectionGroups: new Map(),
  labels: [],
  verticalExaggeration: 30,
  pressureOpacity: 0.8,
  showIntersections: false,
  showLabels: true,
  showWireframe: false,
  showWind: true,
  showPressureContours: true,
  windParticleSize: 2.8,
  selectedLevel: 700,
  demIsDemo: false,
  demIsOnline: false,
  pressureIsDemo: false,
  dragMode: "pan"
};

const ui = {
  app: document.getElementById("app"),
  exaggeration: document.getElementById("exaggeration"),
  exaggerationValue: document.getElementById("exaggerationValue"),
  pressureOpacity: document.getElementById("pressureOpacity"),
  opacityValue: document.getElementById("opacityValue"),
  levelControls: document.getElementById("levelControls"),
  monthSelect: document.getElementById("monthSelect"),
  prevMonth: document.getElementById("prevMonth"),
  nextMonth: document.getElementById("nextMonth"),
  showWind: document.getElementById("showWind"),
  windParticleSize: document.getElementById("windParticleSize"),
  windParticleSizeValue: document.getElementById("windParticleSizeValue"),
  countryBoundaryColor: document.getElementById("countryBoundaryColor"),
  countryBoundaryWidth: document.getElementById("countryBoundaryWidth"),
  countryBoundaryWidthValue: document.getElementById("countryBoundaryWidthValue"),
  showPressureContours: document.getElementById("showPressureContours"),
  showIntersections: document.getElementById("showIntersections"),
  showLabels: document.getElementById("showLabels"),
  showWireframe: document.getElementById("showWireframe"),
  dataAttribution: document.getElementById("dataAttribution")
};

try {
  initScene();
  await loadData();
  await loadCountryBoundaries();
  loadTerrainPhotoTexture().then(applyTerrainPhotoTexture);
  buildUI();
  createTerrainMesh();
  createMapReferenceFeatures();
  createCountryBoundaries();
  rebuildAtmosphere();
  updateLabels();
  updateStatus();
  resetCamera();
  animate();
} catch (error) {
  console.error(error);
  showFatalError(error);
}

function initScene() {
  state.scene = new THREE.Scene();
  state.scene.background = new THREE.Color(0xf8fbff);
  state.scene.fog = new THREE.Fog(0xf8fbff, 120, 360);

  state.perspectiveCamera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 900);
  state.perspectiveCamera.up.set(0, 0, 1);
  state.topDownCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
  state.topDownCamera.up.set(0, 1, 0);
  state.camera = state.perspectiveCamera;
  updateCameraProjection();

  state.renderer = new THREE.WebGLRenderer({ antialias: true });
  state.renderer.setSize(window.innerWidth, window.innerHeight);
  state.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  state.renderer.shadowMap.enabled = false;
  ui.app.appendChild(state.renderer.domElement);

  state.labelRenderer = new CSS2DRenderer();
  state.labelRenderer.setSize(window.innerWidth, window.innerHeight);
  state.labelRenderer.domElement.style.position = "fixed";
  state.labelRenderer.domElement.style.inset = "0";
  state.labelRenderer.domElement.style.pointerEvents = "none";
  ui.app.appendChild(state.labelRenderer.domElement);

  state.controls = new OrbitControls(state.camera, state.renderer.domElement);
  state.controls.enabled = true;
  state.controls.enableRotate = true;
  state.controls.enableZoom = true;
  state.controls.enablePan = true;
  state.controls.enableDamping = true;
  state.controls.dampingFactor = 0.08;
  state.controls.screenSpacePanning = true;
  state.controls.minDistance = 1.2;
  state.controls.maxDistance = 260;
  state.controls.zoomSpeed = 1.05;
  state.controls.panSpeed = 1.05;
  state.controls.keyPanSpeed = 28;
  state.controls.mouseButtons = {
    LEFT: THREE.MOUSE.PAN,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: THREE.MOUSE.ROTATE
  };
  state.controls.touches = {
    ONE: THREE.TOUCH.PAN,
    TWO: THREE.TOUCH.DOLLY_PAN
  };
  state.controls.listenToKeyEvents(window);
  state.controls.target.set(0, 0, 1.6);
  state.renderer.domElement.addEventListener("contextmenu", event => event.preventDefault());
  state.renderer.domElement.addEventListener("dblclick", focusTerrainAtPointer);

  const ambient = new THREE.AmbientLight(0xc9d7df, 1.45);
  state.scene.add(ambient);

  const key = new THREE.DirectionalLight(0xffffff, 2.3);
  key.position.set(-7, -9, 13);
  state.scene.add(key);

  const fill = new THREE.DirectionalLight(0x9ec8ff, 0.55);
  fill.position.set(8, 4, 8);
  state.scene.add(fill);

  window.addEventListener("resize", () => {
    updateCameraProjection();
    state.renderer.setSize(window.innerWidth, window.innerHeight);
    state.labelRenderer.setSize(window.innerWidth, window.innerHeight);
    updateCountryBoundaryResolution();
  });
}

async function loadData() {
  let dem = null;
  let pressure = null;

  try {
    dem = await loadJsonWithTimeout("data/east_asia_dem.json", LOCAL_DATA_TIMEOUT_MS);
    validateGrid(dem.lon, dem.lat, dem.elevation_m, "DEM");
    state.demIsDemo = false;
    state.demIsOnline = false;
  } catch (error) {
    if (ENABLE_ONLINE_DEM_FALLBACK) {
      try {
        dem = await loadOnlineTerrariumDEM();
        validateGrid(dem.lon, dem.lat, dem.elevation_m, "online DEM");
        state.demIsDemo = false;
        state.demIsOnline = true;
      } catch (onlineError) {
        dem = generateDemoTerrain();
        state.demIsDemo = true;
        state.demIsOnline = false;
      }
    } else {
      dem = generateDemoTerrain();
      state.demIsDemo = true;
      state.demIsOnline = false;
    }
  }

  try {
    const climatology = await loadJsonWithTimeout("data/monthly_climatology_pressure_wind.json", LOCAL_DATA_TIMEOUT_MS);
    validateMonthlyClimatology(climatology);
    state.monthlyClimatology = climatology;
    state.currentMonth = 3;
    pressure = pressureDataForMonth(state.currentMonth);
    state.pressureIsDemo = false;
    state.precomputedPressureGeometry = await loadPrecomputedPressureGeometry();
  } catch (climatologyError) {
    try {
      pressure = await loadJsonWithTimeout("data/pressure_surfaces.json", LOCAL_DATA_TIMEOUT_MS);
      for (const level of pressure.levels_hPa) {
        validateGrid(pressure.lon, pressure.lat, pressure.z_m[String(level)], `${level} hPa`);
      }
      state.monthlyClimatology = null;
      state.precomputedPressureGeometry = null;
      state.pressureIsDemo = false;
    } catch (error) {
      pressure = generateDemoPressureSurfaces(dem.lon, dem.lat);
      state.monthlyClimatology = null;
      state.precomputedPressureGeometry = null;
      state.pressureIsDemo = true;
    }
  }

  state.terrainData = dem;
  state.pressureData = pressure;
}

async function loadPrecomputedPressureGeometry() {
  try {
    const geometry = await loadJsonWithTimeout("data/precomputed_pressure_geometry.json", LOCAL_DATA_TIMEOUT_MS);
    const meta = geometry.metadata ?? {};
    if (meta.pressure_render_nx !== PRESSURE_RENDER_NX || meta.pressure_render_ny !== PRESSURE_RENDER_NY) {
      console.warn("Ignoring precomputed pressure geometry because render grid dimensions do not match.");
      return null;
    }
    return geometry;
  } catch (error) {
    console.warn("Precomputed pressure geometry unavailable; falling back to runtime terrain clipping.", error);
    return null;
  }
}

async function loadCountryBoundaries() {
  try {
    const topo = await loadJsonWithTimeout(COUNTRY_BOUNDARY_URL, LOCAL_DATA_TIMEOUT_MS);
    state.countryBoundaryGeojson = topojsonMesh(topo, topo.objects.countries);
    const countries = topojsonFeature(topo, topo.objects.countries);
    state.countryLandFeatures = countries.features
      .filter(feature => feature.geometry)
      .map(feature => ({ ...feature, bbox: featureBbox(feature) }))
      .filter(feature => feature.bbox.maxLon >= LON_MIN && feature.bbox.minLon <= LON_MAX && feature.bbox.maxLat >= LAT_MIN && feature.bbox.minLat <= LAT_MAX);
    state.landMaskCache.clear();
    state.displayTerrainSampleCache.clear();
  } catch (error) {
    state.countryBoundaryGeojson = null;
    state.countryLandFeatures = null;
    state.landMaskCache.clear();
    state.displayTerrainSampleCache.clear();
  }
}

async function loadTerrainPhotoTexture() {
  if (window.location.protocol === "file:") return;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), ONLINE_DEM_TIMEOUT_MS);
  try {
    const image = await loadImage(SATELLITE_TEXTURE_URL, controller.signal);
    const texture = new THREE.Texture(image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = Math.min(8, state.renderer.capabilities.getMaxAnisotropy());
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    state.terrainPhotoTexture = texture;
    state.terrainPhotoSource = "Prebuilt local Esri World Imagery texture";
  } catch (error) {
    state.terrainPhotoTexture = null;
    state.terrainPhotoSource = "Hypsometric DEM colors; satellite imagery failed to load";
  } finally {
    window.clearTimeout(timeout);
  }
}

function validateMonthlyClimatology(data) {
  if (!data.months || !data.levels_hPa || !data.lon || !data.lat) {
    throw new Error("Monthly climatology file is malformed");
  }
  for (let month = 1; month <= 12; month++) {
    const key = String(month).padStart(2, "0");
    const monthData = data.months[key];
    if (!monthData?.z_m || !monthData?.u_ms || !monthData?.v_ms) {
      throw new Error(`Monthly climatology missing ${key}`);
    }
    for (const level of data.levels_hPa) {
      validateGrid(data.lon, data.lat, monthData.z_m[String(level)], `${key} ${level} hPa height`);
      validateGrid(data.lon, data.lat, monthData.u_ms[String(level)], `${key} ${level} hPa u wind`);
      validateGrid(data.lon, data.lat, monthData.v_ms[String(level)], `${key} ${level} hPa v wind`);
    }
  }
}

function pressureDataForMonth(month) {
  const key = String(month).padStart(2, "0");
  const source = state.monthlyClimatology;
  const monthData = source.months[key];
  return {
    lon: source.lon,
    lat: source.lat,
    levels_hPa: source.levels_hPa,
    z_m: monthData.z_m,
    u_ms: monthData.u_ms,
    v_ms: monthData.v_ms,
    metadata: {
      ...source.metadata,
      selected_month: key,
      selected_month_name: MONTH_NAMES[month - 1]
    }
  };
}

async function loadJsonWithTimeout(url, timeoutMs) {
  if (window.location.protocol === "file:") {
    throw new Error("Local JSON auto-loading requires an HTTP server; skipping file:// fetch.");
  }
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error(`${url} not found`);
    return await response.json();
  } finally {
    window.clearTimeout(timeout);
  }
}

async function loadOnlineTerrariumDEM() {
  const nx = 180;
  const ny = 110;
  const lon = linspace(LON_MIN, LON_MAX, nx);
  const lat = linspace(LAT_MIN, LAT_MAX, ny);
  const tileCache = new Map();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), ONLINE_DEM_TIMEOUT_MS);

  try {
    const requiredTiles = new Set();
    for (const phi of lat) {
      for (const lambda of lon) {
        const tile = lonLatToTile(lambda, phi, ONLINE_DEM_ZOOM);
        requiredTiles.add(`${tile.x}/${tile.y}`);
      }
    }

    await Promise.all([...requiredTiles].map(key => {
      const [x, y] = key.split("/").map(Number);
      return getTerrariumTile(x, y, ONLINE_DEM_ZOOM, tileCache, controller.signal);
    }));

    const elevation_m = lat.map(phi => lon.map(lambda => {
      const tile = lonLatToTile(lambda, phi, ONLINE_DEM_ZOOM);
      const decoded = tileCache.get(`${tile.z}/${tile.x}/${tile.y}`);
      if (!decoded) return 0;
      const px = THREE.MathUtils.clamp(Math.floor(tile.u * 256), 0, 255);
      const py = THREE.MathUtils.clamp(Math.floor(tile.v * 256), 0, 255);
      return decoded[py * 256 + px];
    }));

    return {
      lon,
      lat,
      elevation_m,
      metadata: {
        source: `Real DEM: Mapzen/AWS Terrarium elevation tiles, z${ONLINE_DEM_ZOOM}; mosaic from public DEM sources including SRTM, ETOPO1, GMTED and national datasets`,
        notes: "Loaded live from elevation-tiles-prod Terrarium PNG tiles."
      }
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

async function getTerrariumTile(x, y, z, cache, signal) {
  const key = `${z}/${x}/${y}`;
  if (cache.has(key)) return cache.get(key);
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
  const image = await loadImage(url, signal);
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, 256, 256).data;
  const elevations = new Float32Array(256 * 256);
  for (let i = 0, p = 0; i < elevations.length; i++, p += 4) {
    elevations[i] = data[p] * 256 + data[p + 1] + data[p + 2] / 256 - 32768;
  }
  cache.set(key, elevations);
  return elevations;
}

function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      image.src = "";
      reject(new Error(`Aborted ${url}`));
    };
    signal.addEventListener("abort", abort, { once: true });
    image.crossOrigin = "anonymous";
    image.onload = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      resolve(image);
    };
    image.onerror = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      reject(new Error(`Could not load ${url}`));
    };
    image.src = url;
  });
}

function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const latRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(lat, -85.05112878, 85.05112878));
  const xFloat = (lon + 180) / 360 * n;
  const yFloat = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n;
  const x = THREE.MathUtils.clamp(Math.floor(xFloat), 0, n - 1);
  const y = THREE.MathUtils.clamp(Math.floor(yFloat), 0, n - 1);
  return {
    z,
    x,
    y,
    u: xFloat - x,
    v: yFloat - y
  };
}

function validateGrid(lon, lat, grid, label) {
  if (!Array.isArray(lon) || !Array.isArray(lat) || !Array.isArray(grid)) {
    throw new Error(`${label} grid is malformed`);
  }
  if (grid.length !== lat.length || grid.some(row => !Array.isArray(row) || row.length !== lon.length)) {
    throw new Error(`${label} dimensions do not match lon/lat arrays`);
  }
}

function generateDemoTerrain() {
  const nx = 160;
  const ny = 100;
  const lon = linspace(LON_MIN, LON_MAX, nx);
  const lat = linspace(LAT_MIN, LAT_MAX, ny);
  const elevation_m = lat.map(phi => lon.map(lambda => syntheticElevation(lambda, phi)));
  return {
    lon,
    lat,
    elevation_m,
    metadata: {
      source: "DEMO synthetic terrain, not scientific data",
      notes: "Analytic terrain shaped to suggest East Asian relief for interaction prototyping."
    }
  };
}

function generateDemoPressureSurfaces(lon = linspace(LON_MIN, LON_MAX, 160), lat = linspace(LAT_MIN, LAT_MAX, 100)) {
  const baseHeight = {
    1000: 120,
    925: 760,
    850: 1460,
    700: 3100,
    500: 5600,
    200: 11800
  };
  const z_m = {};
  const u_ms = {};
  const v_ms = {};

  for (const level of DEFAULT_LEVELS) {
    z_m[String(level)] = lat.map(phi => lon.map(lambda => {
      const wave1 = 160 * Math.sin((lambda - 88) * Math.PI / 38) * Math.cos((phi - 33) * Math.PI / 24);
      const wave2 = 95 * Math.cos((lambda + phi) * Math.PI / 32);
      const thermalSlope = (500 - level) * 0.8 + (phi - LAT0) * (level <= 700 ? -10 : -3);
      const tibetBulge = gaussian(lambda, phi, 92, 32, 17, 8, 1) * (level <= 700 ? 190 : 70);
      return baseHeight[level] + wave1 + wave2 + thermalSlope + tibetBulge;
    }));
    u_ms[String(level)] = lat.map(phi => lon.map(lambda => 10 + (500 - level) * 0.018 + 4 * Math.sin((phi - 30) * Math.PI / 18)));
    v_ms[String(level)] = lat.map(phi => lon.map(lambda => 2 * Math.cos((lambda - 100) * Math.PI / 24)));
  }

  return {
    lon,
    lat,
    levels_hPa: DEFAULT_LEVELS,
    z_m,
    u_ms,
    v_ms,
    metadata: {
      source: "DEMO pressure surfaces and winds are demo approximations",
      notes: "Standard-atmosphere-like heights with gentle waves; not weather analysis."
    }
  };
}

function createTerrainMesh() {
  disposeObject(state.terrainMesh);
  disposeObject(state.terrainWireframe);

  const { lon, lat, elevation_m } = state.terrainData;
  const geometry = new THREE.BufferGeometry();
  const vertices = [];
  const colors = [];
  const uvs = [];
  const indices = [];

  for (let j = 0; j < lat.length; j++) {
    for (let i = 0; i < lon.length; i++) {
      const rawElevation = elevation_m[j][i];
      const displayElevation = displayTerrainElevation(lon[i], lat[j], rawElevation);
      const p = project(lon[i], lat[j], displayElevation);
      vertices.push(p.x, p.y, p.z);
      const color = terrainColor(displayElevation, rawElevation > 0);
      colors.push(color.r, color.g, color.b);
      uvs.push((lon[i] - LON_MIN) / (LON_MAX - LON_MIN), (lat[j] - LAT_MIN) / (LAT_MAX - LAT_MIN));
    }
  }

  for (let j = 0; j < lat.length - 1; j++) {
    for (let i = 0; i < lon.length - 1; i++) {
      const a = j * lon.length + i;
      const b = a + 1;
      const c = a + lon.length;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshStandardMaterial({
    map: state.terrainPhotoTexture,
    vertexColors: !state.terrainPhotoTexture,
    roughness: 0.88,
    metalness: 0.02,
    side: THREE.DoubleSide
  });

  state.terrainMesh = new THREE.Mesh(geometry, material);
  state.scene.add(state.terrainMesh);

  const wireMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.16,
    wireframe: true,
    depthWrite: false
  });
  state.terrainWireframe = new THREE.Mesh(geometry.clone(), wireMaterial);
  state.terrainWireframe.visible = state.showWireframe;
  state.scene.add(state.terrainWireframe);
}

function applyTerrainPhotoTexture() {
  if (!state.terrainMesh?.material || !state.terrainPhotoTexture) return;
  state.terrainMesh.material.map = state.terrainPhotoTexture;
  state.terrainMesh.material.vertexColors = false;
  state.terrainMesh.material.needsUpdate = true;
}

function createMapReferenceFeatures() {
  disposeObject(state.referenceGroup);
  const group = new THREE.Group();
  const lonMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthWrite: false });
  const latMaterial = new THREE.LineBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.22, depthWrite: false });

  for (let lon = 60; lon <= 150; lon += 10) {
    const points = [];
    for (let lat = LAT_MIN; lat <= LAT_MAX; lat += 0.75) {
      const z = sampleDisplayTerrainAt(lon, lat) + 70;
      const p = project(lon, lat, z);
      points.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), lonMaterial);
    line.renderOrder = 4;
    group.add(line);
  }

  for (let lat = 15; lat <= 60; lat += 5) {
    const points = [];
    for (let lon = LON_MIN; lon <= LON_MAX; lon += 0.75) {
      const z = sampleDisplayTerrainAt(lon, lat) + 70;
      const p = project(lon, lat, z);
      points.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), latMaterial);
    line.renderOrder = 4;
    group.add(line);
  }

  state.referenceGroup = group;
  state.scene.add(group);
}

function createCountryBoundaries() {
  disposeObject(state.countryBoundaryGroup);
  if (!state.countryBoundaryGeojson?.coordinates) return;

  const group = new THREE.Group();
  const outlineMaterial = new LineMaterial({
    color: 0x071018,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
    linewidth: state.countryBoundaryWidth + 2.2,
    resolution: new THREE.Vector2(window.innerWidth, window.innerHeight)
  });
  const lineMaterial = new LineMaterial({
    color: new THREE.Color(state.countryBoundaryColor),
    transparent: true,
    opacity: 0.86,
    depthTest: false,
    depthWrite: false,
    linewidth: state.countryBoundaryWidth,
    resolution: new THREE.Vector2(window.innerWidth, window.innerHeight)
  });

  for (const lineString of state.countryBoundaryGeojson.coordinates) {
    addBoundaryLineString(group, lineString, outlineMaterial, lineMaterial);
  }

  state.countryBoundaryGroup = group;
  state.scene.add(group);
}

function addBoundaryLineString(group, lineString, outlineMaterial, lineMaterial) {
  let current = [];
  const flush = () => {
    if (current.length < 2) {
      current = [];
      return;
    }
    const positions = current.flatMap(point => [point.x, point.y, point.z]);
    const outline = createBoundaryLine(positions, outlineMaterial);
    outline.renderOrder = 12;
    group.add(outline);
    const line = createBoundaryLine(positions, lineMaterial);
    line.renderOrder = 13;
    group.add(line);
    current = [];
  };

  for (let i = 0; i < lineString.length - 1; i++) {
    const a = lineString[i];
    const b = lineString[i + 1];
    const lonA = a[0], latA = a[1];
    const lonB = b[0], latB = b[1];
    if (Math.abs(lonB - lonA) > 30 || !segmentIntersectsBounds(lonA, latA, lonB, latB)) {
      flush();
      continue;
    }

    const stepCount = Math.max(2, Math.ceil(Math.max(Math.abs(lonB - lonA), Math.abs(latB - latA)) / 0.35));
    for (let s = 0; s <= stepCount; s++) {
      if (i > 0 && s === 0) continue;
      const t = s / stepCount;
      const lon = THREE.MathUtils.lerp(lonA, lonB, t);
      const lat = THREE.MathUtils.lerp(latA, latB, t);
      if (lon < LON_MIN || lon > LON_MAX || lat < LAT_MIN || lat > LAT_MAX) {
        flush();
        continue;
      }
      const p = project(lon, lat, sampleDisplayTerrainAt(lon, lat) + 105);
      current.push(new THREE.Vector3(p.x, p.y, p.z));
    }
  }
  flush();
}

function createBoundaryLine(positions, material) {
  const geometry = new LineGeometry();
  geometry.setPositions(positions);
  const line = new Line2(geometry, material);
  line.computeLineDistances();
  return line;
}

function segmentIntersectsBounds(lonA, latA, lonB, latB) {
  const minLon = Math.min(lonA, lonB);
  const maxLon = Math.max(lonA, lonB);
  const minLat = Math.min(latA, latB);
  const maxLat = Math.max(latA, latB);
  return maxLon >= LON_MIN && minLon <= LON_MAX && maxLat >= LAT_MIN && minLat <= LAT_MAX;
}

function createPressureSurfaceMesh(level) {
  const previous = state.pressureMeshes.get(level);
  disposeObject(previous);

  const renderGrid = pressureRenderGrid(level);
  const lon = renderGrid.lon;
  const lat = renderGrid.lat;
  const grid = renderGrid.z_m;
  const geometry = new THREE.BufferGeometry();
  const vertices = [];

  for (let j = 0; j < lat.length; j++) {
    for (let i = 0; i < lon.length; i++) {
      const p = project(lon[i], lat[j], grid[j][i]);
      vertices.push(p.x, p.y, p.z);
    }
  }

  const indices = pressureSurfaceIndices(level, lon, lat, grid);

  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshStandardMaterial({
    color: levelColors[level] ?? 0xffffff,
    transparent: true,
    opacity: state.pressureOpacity,
    roughness: 0.45,
    metalness: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    colorWrite: state.pressureOpacity > 0
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 3;
  mesh.visible = level === state.selectedLevel;
  state.scene.add(mesh);
  state.pressureMeshes.set(level, mesh);
}

function pressureSurfaceIndices(level, lon, lat, grid) {
  const precomputed = precomputedTriangleMask(level);
  if (precomputed) return indicesFromTriangleMask(precomputed, lon.length, lat.length);
  return runtimePressureSurfaceIndices(lon, lat, grid);
}

function precomputedTriangleMask(level) {
  const monthKey = String(state.currentMonth).padStart(2, "0");
  return state.precomputedPressureGeometry?.months?.[monthKey]?.[String(level)]?.triangle_mask_base64 ?? null;
}

function indicesFromTriangleMask(maskBase64, nx, ny) {
  const binary = atob(maskBase64);
  const indices = [];
  let bitIndex = 0;

  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;

      if (maskBitIsSet(binary, bitIndex)) indices.push(a, c, b);
      bitIndex++;
      if (maskBitIsSet(binary, bitIndex)) indices.push(b, c, d);
      bitIndex++;
    }
  }

  return indices;
}

function maskBitIsSet(binary, bitIndex) {
  return (binary.charCodeAt(bitIndex >> 3) & (1 << (bitIndex & 7))) !== 0;
}

function runtimePressureSurfaceIndices(lon, lat, grid) {
  const indices = [];
  for (let j = 0; j < lat.length - 1; j++) {
    for (let i = 0; i < lon.length - 1; i++) {
      const a = j * lon.length + i;
      const b = a + 1;
      const c = a + lon.length;
      const d = c + 1;
      if (pressureVertexIsAboveTerrain(lon[i], lat[j], grid[j][i])
          && pressureVertexIsAboveTerrain(lon[i], lat[j + 1], grid[j + 1][i])
          && pressureVertexIsAboveTerrain(lon[i + 1], lat[j], grid[j][i + 1])) {
        indices.push(a, c, b);
      }
      if (pressureVertexIsAboveTerrain(lon[i + 1], lat[j], grid[j][i + 1])
          && pressureVertexIsAboveTerrain(lon[i], lat[j + 1], grid[j + 1][i])
          && pressureVertexIsAboveTerrain(lon[i + 1], lat[j + 1], grid[j + 1][i + 1])) {
        indices.push(b, c, d);
      }
    }
  }
  return indices;
}

function createPressureHeightContours(level) {
  const old = state.pressureContourGroups.get(level);
  disposeObject(old);

  const renderGrid = pressureRenderGrid(level);
  const lon = renderGrid.lon;
  const lat = renderGrid.lat;
  const grid = renderGrid.z_m;
  const group = new THREE.Group();
  const baseColor = new THREE.Color(levelColors[level] ?? 0xffffff);
  const flat = grid.flat();
  const zMin = Math.min(...flat);
  const zMax = Math.max(...flat);
  const interval = contourIntervalForLevel(level);
  const thresholds = [];
  for (let value = Math.ceil(zMin / interval) * interval; value <= zMax; value += interval) {
    thresholds.push(value);
  }
  const outlineMaterial = new THREE.LineBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false
  });
  const minorMaterial = new THREE.LineBasicMaterial({
    color: baseColor.clone().lerp(new THREE.Color(0xffffff), 0.9),
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false
  });
  const majorMaterial = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.94,
    depthTest: false,
    depthWrite: false
  });

  const values = [];
  for (let j = 0; j < lat.length; j++) {
    for (let i = 0; i < lon.length; i++) {
      values.push(grid[j][i]);
    }
  }

  const contours = d3Contours()
    .size([lon.length, lat.length])
    .thresholds(thresholds)(values);

  for (const contour of contours) {
    const major = Math.abs(contour.value / (interval * 2) - Math.round(contour.value / (interval * 2))) < 0.001;
    for (const polygon of contour.coordinates) {
      for (const ring of polygon) {
        if (ring.length < 8) continue;
        let points = [];
        const flush = () => {
          if (points.length < 2) {
            points = [];
            return;
          }
          const geometry = new THREE.BufferGeometry().setFromPoints(points);
          const outline = new THREE.Line(geometry.clone(), outlineMaterial);
          outline.renderOrder = 20;
          group.add(outline);
          const line = new THREE.Line(geometry, major ? majorMaterial : minorMaterial);
          line.renderOrder = major ? 22 : 21;
          group.add(line);
          points = [];
        };
        for (const [x, y] of ring) {
          const pointLon = interpolateArray(lon, x);
          const pointLat = interpolateArray(lat, y);
          if (!pressureVertexIsAboveTerrain(pointLon, pointLat, contour.value, 45)) {
            flush();
            continue;
          }
          const p = project(pointLon, pointLat, contour.value + 170);
          points.push(new THREE.Vector3(p.x, p.y, p.z));
        }
        flush();
      }
    }
  }

  group.visible = state.showPressureContours && (state.pressureMeshes.get(level)?.visible ?? false);
  state.scene.add(group);
  state.pressureContourGroups.set(level, group);
}

function contourIntervalForLevel(level) {
  if (level === SURFACE_LEVEL) return 25;
  if (level >= 925) return 20;
  if (level >= 850) return 20;
  if (level >= 700) return 30;
  return 60;
}

function createSurfaceLayer() {
  disposeObject(state.pressureMeshes.get(SURFACE_LEVEL));
  const group = new THREE.Group();
  group.visible = state.selectedLevel === SURFACE_LEVEL;
  state.scene.add(group);
  state.pressureMeshes.set(SURFACE_LEVEL, group);
}

function createSurfacePressureContours() {
  disposeObject(state.pressureContourGroups.get(SURFACE_LEVEL));

  const surface = computeSurfacePressureGrid();
  const group = new THREE.Group();
  const flat = surface.p_hPa.flat();
  const pMin = Math.min(...flat);
  const pMax = Math.max(...flat);
  const interval = contourIntervalForLevel(SURFACE_LEVEL);
  const thresholds = [];
  for (let value = Math.ceil(pMin / interval) * interval; value <= pMax; value += interval) {
    thresholds.push(value);
  }

  const outlineMaterial = new THREE.LineBasicMaterial({
    color: 0x00131c,
    transparent: true,
    opacity: 0.98,
    depthTest: false,
    depthWrite: false
  });
  const lineMaterial = new THREE.LineBasicMaterial({
    color: levelColors[SURFACE_LEVEL],
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false
  });

  const values = [];
  for (let j = 0; j < surface.lat.length; j++) {
    for (let i = 0; i < surface.lon.length; i++) {
      values.push(surface.p_hPa[j][i]);
    }
  }

  const contours = d3Contours()
    .size([surface.lon.length, surface.lat.length])
    .thresholds(thresholds)(values);

  for (const contour of contours) {
    for (const polygon of contour.coordinates) {
      for (const ring of polygon) {
        if (ring.length < 8) continue;
        const points = ring.map(([x, y]) => {
          const pointLon = interpolateArray(surface.lon, x);
          const pointLat = interpolateArray(surface.lat, y);
          const p = project(pointLon, pointLat, sampleDisplayTerrainAt(pointLon, pointLat) + 130);
          return new THREE.Vector3(p.x, p.y, p.z);
        });
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        const outline = new THREE.Line(geometry.clone(), outlineMaterial);
        outline.renderOrder = 23;
        group.add(outline);
        const line = new THREE.Line(geometry, lineMaterial);
        line.renderOrder = 24;
        group.add(line);
      }
    }
  }

  group.visible = state.showPressureContours && (state.pressureMeshes.get(SURFACE_LEVEL)?.visible ?? false);
  state.scene.add(group);
  state.pressureContourGroups.set(SURFACE_LEVEL, group);
}

function createWindVectors(level) {
  disposeObject(state.windGroups.get(level));
  const group = new THREE.Group();
  const windData = level === SURFACE_LEVEL ? computeSurfaceWindData() : {
    lon: state.pressureData.lon,
    lat: state.pressureData.lat,
    uGrid: state.pressureData.u_ms?.[String(level)],
    vGrid: state.pressureData.v_ms?.[String(level)],
    zGrid: state.pressureData.z_m[String(level)]
  };
  const { lon, lat, uGrid, vGrid, zGrid } = windData;
  if (!uGrid || !vGrid || !zGrid) {
    state.windGroups.set(level, group);
    state.scene.add(group);
    return;
  }

  const samples = [];
  const color = new THREE.Color(levelColors[level] ?? 0xffffff);
  const colors = [];
  const particleCount = level === state.selectedLevel ? 1800 : 1200;
  const trailSteps = 7;
  const tailPositions = new Float32Array(particleCount * (trailSteps - 1) * 2 * 3);
  const tailColors = new Float32Array(particleCount * (trailSteps - 1) * 2 * 3);
  const seedBase = level === SURFACE_LEVEL ? 37 : Number(level);

  for (let n = 0; n < particleCount; n++) {
    const seed = n + seedBase * 1009;
    const start = findValidWindParticleStart(level, lon, lat, zGrid, seed);
    const particleLon = start.lon;
    const particleLat = start.lat;
    const u = sampleGrid(lon, lat, uGrid, particleLon, particleLat);
    const v = sampleGrid(lon, lat, vGrid, particleLon, particleLat);
    const speed = Math.hypot(u, v);
    samples.push({
      lon: particleLon,
      lat: particleLat,
      age: fractionalNoise(seed * 3.19) * 8,
      trail: 0.22 + fractionalNoise(seed * 5.71) * 0.2,
      history: []
    });
    const t = THREE.MathUtils.clamp(speed / 45, 0, 1);
    const c = color.clone().lerp(new THREE.Color(0xffffff), 0.72 + t * 0.25);
    colors.push(c.r, c.g, c.b);
  }

  const positions = new Float32Array(samples.length * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: state.windParticleSize,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 1,
    map: getWindParticleTexture(),
    alphaTest: 0.03,
    depthTest: false,
    depthWrite: false
  });
  const points = new THREE.Points(geometry, material);
  points.renderOrder = 30;

  const tailGeometry = new THREE.BufferGeometry();
  tailGeometry.setAttribute("position", new THREE.BufferAttribute(tailPositions, 3));
  tailGeometry.setAttribute("color", new THREE.BufferAttribute(tailColors, 3));
  const tailMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    depthTest: false,
    depthWrite: false
  });
  const tails = new THREE.LineSegments(tailGeometry, tailMaterial);
  tails.renderOrder = 29;

  group.add(tails);
  group.add(points);
  group.userData = { level, seedBase, samples, geometry, tailGeometry, trailSteps, lon, lat, uGrid, vGrid, zGrid };
  updateWindGroupGeometry(group, 0);
  group.visible = state.showWind && (state.pressureMeshes.get(level)?.visible ?? false);
  state.windGroups.set(level, group);
  state.scene.add(group);
}

function updateWindGroupGeometry(group, timeSeconds) {
  const { samples, geometry, tailGeometry, trailSteps, lon, lat, uGrid, vGrid, zGrid } = group.userData;
  if (!samples || !geometry) return;
  const positions = geometry.attributes.position.array;
  const tailPositions = tailGeometry?.attributes.position.array;
  const tailColors = tailGeometry?.attributes.color.array;
  const dt = Math.min(0.08, Math.max(0.01, timeSeconds - (group.userData.lastTime ?? timeSeconds)));
  group.userData.lastTime = timeSeconds;
  const headColor = new THREE.Color(0xe9fbff);
  const tailColor = new THREE.Color(0x2c4f62);

  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index];
    const u = sampleGrid(lon, lat, uGrid, sample.lon, sample.lat);
    const v = sampleGrid(lon, lat, vGrid, sample.lon, sample.lat);
    const speed = Math.hypot(u, v);
    const motionScale = 0.22;
    const metersPerDegreeLon = METERS_PER_DEGREE * Math.cos(THREE.MathUtils.degToRad(sample.lat));
    sample.lon += (u / metersPerDegreeLon) * METERS_PER_DEGREE * motionScale * dt;
    sample.lat += (v / METERS_PER_DEGREE) * METERS_PER_DEGREE * motionScale * dt;
    sample.age += dt * (0.7 + speed * 0.035);

    const z = sampleGrid(lon, lat, zGrid, sample.lon, sample.lat);
    const invalid = sample.lon < lon[0]
      || sample.lon > lon[lon.length - 1]
      || sample.lat < lat[0]
      || sample.lat > lat[lat.length - 1]
      || sample.age > 9
      || !windPointIsVisible(group.userData.level, sample.lon, sample.lat, z);

    if (invalid) {
      const seed = (index + 1) * (group.userData.seedBase + 17) + timeSeconds;
      const start = findValidWindParticleStart(group.userData.level, lon, lat, zGrid, seed);
      sample.lon = start.lon;
      sample.lat = start.lat;
      sample.age = 0;
      sample.history = [];
    }

    const displayZ = sampleGrid(lon, lat, zGrid, sample.lon, sample.lat);
    const p3 = project(sample.lon, sample.lat, displayZ + 115);
    sample.history.unshift([p3.x, p3.y, p3.z]);
    while (sample.history.length > trailSteps) sample.history.pop();
    while (sample.history.length < trailSteps) sample.history.push([p3.x, p3.y, p3.z]);

    const p = index * 3;
    positions[p] = p3.x;
    positions[p + 1] = p3.y;
    positions[p + 2] = p3.z;

    if (tailPositions && tailColors) {
      for (let h = 0; h < trailSteps - 1; h++) {
        const segment = (index * (trailSteps - 1) + h) * 2;
        const a = sample.history[h + 1];
        const b = sample.history[h];
        const fadeA = h / (trailSteps - 1);
        const fadeB = (h + 0.65) / (trailSteps - 1);
        const colorA = headColor.clone().lerp(tailColor, fadeA);
        const colorB = headColor.clone().lerp(tailColor, fadeB);
        const offset = segment * 3;
        tailPositions[offset] = a[0];
        tailPositions[offset + 1] = a[1];
        tailPositions[offset + 2] = a[2];
        tailPositions[offset + 3] = b[0];
        tailPositions[offset + 4] = b[1];
        tailPositions[offset + 5] = b[2];
        tailColors[offset] = colorB.r;
        tailColors[offset + 1] = colorB.g;
        tailColors[offset + 2] = colorB.b;
        tailColors[offset + 3] = colorA.r;
        tailColors[offset + 4] = colorA.g;
        tailColors[offset + 5] = colorA.b;
      }
    }
  }
  geometry.attributes.position.needsUpdate = true;
  if (tailGeometry) {
    tailGeometry.attributes.position.needsUpdate = true;
    tailGeometry.attributes.color.needsUpdate = true;
  }
}

function getWindParticleTexture() {
  if (state.windParticleTexture) return state.windParticleTexture;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.62, "rgba(255,255,255,0.95)");
  gradient.addColorStop(0.82, "rgba(255,255,255,0.42)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  state.windParticleTexture = new THREE.CanvasTexture(canvas);
  return state.windParticleTexture;
}

function updateWindAnimation(timeSeconds) {
  if (!state.showWind) return;
  for (const [level, group] of state.windGroups.entries()) {
    const visible = state.pressureMeshes.get(level)?.visible ?? false;
    group.visible = visible;
    if (visible) updateWindGroupGeometry(group, timeSeconds);
  }
}

function computeIntersectionLines(level) {
  const old = state.intersectionGroups.get(level);
  disposeObject(old);

  const terrain = state.terrainData;
  const pressure = resamplePressureToTerrain(level);
  const group = new THREE.Group();
  const material = new THREE.LineBasicMaterial({
    color: levelColors[level] ?? 0xffffff,
    linewidth: 3,
    transparent: true,
    opacity: 0.96,
    depthTest: true
  });

  for (let j = 0; j < terrain.lat.length - 1; j++) {
    for (let i = 0; i < terrain.lon.length - 1; i++) {
      const corners = [
        sampleCorner(i, j, pressure),
        sampleCorner(i + 1, j, pressure),
        sampleCorner(i + 1, j + 1, pressure),
        sampleCorner(i, j + 1, pressure)
      ];
      const crossings = [];

      for (let k = 0; k < 4; k++) {
        const a = corners[k];
        const b = corners[(k + 1) % 4];
        const hasCrossing = (a.diff === 0 || b.diff === 0 || a.diff * b.diff < 0);
        if (!hasCrossing) continue;

        const denom = a.diff - b.diff;
        const t = Math.abs(denom) < 1e-9 ? 0.5 : THREE.MathUtils.clamp(a.diff / denom, 0, 1);
        crossings.push({
          lon: THREE.MathUtils.lerp(a.lon, b.lon, t),
          lat: THREE.MathUtils.lerp(a.lat, b.lat, t),
          terrainZ: THREE.MathUtils.lerp(a.terrainZ, b.terrainZ, t)
        });
      }

      if (crossings.length >= 2) {
        for (let k = 0; k < crossings.length - 1; k += 2) {
          const a = project(crossings[k].lon, crossings[k].lat, crossings[k].terrainZ + 55);
          const b = project(crossings[k + 1].lon, crossings[k + 1].lat, crossings[k + 1].terrainZ + 55);
          const geometry = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(a.x, a.y, a.z),
            new THREE.Vector3(b.x, b.y, b.z)
          ]);
          const line = new THREE.Line(geometry, material);
          line.renderOrder = 5;
          group.add(line);
        }
      }
    }
  }

  group.visible = state.showIntersections && (state.pressureMeshes.get(level)?.visible ?? false);
  state.scene.add(group);
  state.intersectionGroups.set(level, group);

  function sampleCorner(i, j, pressureGrid) {
    const terrainZ = terrain.elevation_m[j][i];
    const pressureZ = pressureGrid[j][i];
    return {
      lon: terrain.lon[i],
      lat: terrain.lat[j],
      terrainZ,
      diff: pressureZ - terrainZ
    };
  }
}

function updateVerticalExaggeration() {
  createTerrainMesh();
  createMapReferenceFeatures();
  createCountryBoundaries();
  rebuildAtmosphere();
  updateLabels();
  updateStatus();
}

function rebuildAtmosphere() {
  disposeMapObjects(state.pressureMeshes);
  disposeMapObjects(state.pressureContourGroups);
  disposeMapObjects(state.intersectionGroups);
  disposeMapObjects(state.windGroups);

  ensureLevelBuilt(state.selectedLevel);
}

function ensureLevelBuilt(level) {
  if (level === null) return;

  if (level === SURFACE_LEVEL) {
    if (!state.pressureMeshes.has(SURFACE_LEVEL)) createSurfaceLayer();
    if (!state.windGroups.has(SURFACE_LEVEL)) createWindVectors(SURFACE_LEVEL);
    state.pressureMeshes.get(SURFACE_LEVEL).visible = true;
    state.windGroups.get(SURFACE_LEVEL).visible = state.showWind;
    return;
  }

  if (!state.pressureMeshes.has(level)) createPressureSurfaceMesh(level);
  if (!state.pressureContourGroups.has(level)) createPressureHeightContours(level);
  if (!state.intersectionGroups.has(level)) computeIntersectionLines(level);
  if (!state.windGroups.has(level)) createWindVectors(level);
}

function setSelectedLevel(level) {
  state.selectedLevel = level;
  ensureLevelBuilt(level);
  const none = document.getElementById("level-none");
  if (none) none.checked = state.selectedLevel === null;
  const surface = document.getElementById("level-surface");
  if (surface) surface.checked = state.selectedLevel === SURFACE_LEVEL;
  for (const candidate of selectableLevels()) {
    const visible = candidate === state.selectedLevel;
    const input = document.getElementById(`level-${candidate}`);
    if (input) input.checked = visible;
    const mesh = state.pressureMeshes.get(candidate);
    const lines = state.intersectionGroups.get(candidate);
    const contours = state.pressureContourGroups.get(candidate);
    const wind = state.windGroups.get(candidate);
    if (mesh) mesh.visible = visible;
    if (lines) lines.visible = visible && state.showIntersections;
    if (contours) contours.visible = visible && state.showPressureContours;
    if (wind) wind.visible = visible && state.showWind;
  }
  updateLabels();
}

function setClimatologyMonth(month) {
  if (!state.monthlyClimatology) return;
  state.currentMonth = ((month - 1 + 12) % 12) + 1;
  state.pressureData = pressureDataForMonth(state.currentMonth);
  state.pressureRenderGridCache.clear();
  ui.monthSelect.value = String(state.currentMonth);
  rebuildAtmosphere();
  updateLabels();
  updateStatus();
}

function updatePressureOpacity() {
  for (const mesh of state.pressureMeshes.values()) {
    if (!mesh.material) continue;
    mesh.material.opacity = state.pressureOpacity;
    mesh.material.colorWrite = state.pressureOpacity > 0;
    mesh.material.needsUpdate = true;
  }
  ui.opacityValue.textContent = state.pressureOpacity.toFixed(2);
}

function updateWindParticleSize() {
  for (const group of state.windGroups.values()) {
    const points = group.children.find(child => child.isPoints);
    if (points?.material) {
      points.material.size = state.windParticleSize;
      points.material.needsUpdate = true;
    }
  }
  ui.windParticleSizeValue.textContent = state.windParticleSize.toFixed(1);
}

function updateCountryBoundaryStyle() {
  createCountryBoundaries();
  if (ui.countryBoundaryWidthValue) {
    ui.countryBoundaryWidthValue.textContent = `${state.countryBoundaryWidth.toFixed(1)} px`;
  }
}

function updateCountryBoundaryResolution() {
  if (!state.countryBoundaryGroup) return;
  state.countryBoundaryGroup.traverse(object => {
    if (object.material?.isLineMaterial) {
      object.material.resolution.set(window.innerWidth, window.innerHeight);
    }
  });
}

function updateLabels() {
  for (const label of state.labels) {
    label.parent?.remove(label);
  }
  state.labels = [];

  const lonAnchor = 146;
  const latAnchor = 52;
  const surfaceMesh = state.pressureMeshes.get(SURFACE_LEVEL);
  if (surfaceMesh?.visible) {
    const surface = computeSurfacePressureGrid();
    const pressure = sampleGrid(surface.lon, surface.lat, surface.p_hPa, lonAnchor, latAnchor);
    const [minP, maxP] = gridMinMax(surface.p_hPa);
    const p = project(lonAnchor, latAnchor, sampleDisplayTerrainAt(lonAnchor, latAnchor) + 360);
    const node = document.createElement("div");
    node.className = "label3d";
    node.textContent = `Surface ${Math.round(minP)}-${Math.round(maxP)} hPa`;
    node.title = `Derived surface pressure at anchor: ${Math.round(pressure)} hPa`;
    node.style.borderColor = `#${levelColors[SURFACE_LEVEL].toString(16).padStart(6, "0")}`;
    const label = new CSS2DObject(node);
    label.position.set(p.x, p.y, p.z);
    label.visible = state.showLabels;
    surfaceMesh.add(label);
    state.labels.push(label);
  }
  for (const level of state.pressureData.levels_hPa) {
    const mesh = state.pressureMeshes.get(level);
    if (!mesh || !mesh.visible) continue;
    const z = sampleGrid(state.pressureData.lon, state.pressureData.lat, state.pressureData.z_m[String(level)], lonAnchor, latAnchor);
    const p = project(lonAnchor, latAnchor, z);
    const [minZ, maxZ] = gridMinMax(state.pressureData.z_m[String(level)]);
    const node = document.createElement("div");
    node.className = "label3d";
    node.textContent = `${level} hPa ${Math.round(minZ)}-${Math.round(maxZ)} m`;
    node.style.borderColor = `#${(levelColors[level] ?? 0xffffff).toString(16).padStart(6, "0")}`;
    const label = new CSS2DObject(node);
    label.position.set(p.x, p.y, p.z);
    label.visible = state.showLabels;
    mesh.add(label);
    state.labels.push(label);
  }

  const places = [
    ["Tibetan Plateau", 88, 33.5, 360],
    ["Himalaya", 87, 28.2, 520],
    ["Kunlun", 80.5, 36.2, 420],
    ["Tianshan", 82, 42.4, 420],
    ["Qilian", 98, 38, 360],
    ["Mongolian Plateau", 105, 46, 260],
    ["North China Plain", 116, 36, 220],
    ["Japan Sea", 135, 41, 260],
    ["Japan", 139, 36, 260],
    ["Korea", 127, 38, 240]
  ];

  for (const [name, lon, lat, lift] of places) {
    const z = sampleDisplayTerrainAt(lon, lat) + lift;
    const p = project(lon, lat, z);
    const node = document.createElement("div");
    node.className = "place-label";
    node.textContent = name;
    const label = new CSS2DObject(node);
    label.position.set(p.x, p.y, p.z);
    label.visible = state.showLabels;
    state.scene.add(label);
    state.labels.push(label);
  }
}

function resetCamera() {
  setCamera(0, -82.0, 148.6, 0, 0, 2.2);
}

function setTopDownCamera() {
  useCamera(state.topDownCamera);
  state.topDownCamera.position.set(0, 0, 500);
  state.topDownCamera.zoom = 1;
  updateCameraProjection();
  state.controls.target.set(0, 0, 0);
  state.controls.update();
}

function buildUI() {
  ui.levelControls.innerHTML = "";
  ui.monthSelect.innerHTML = "";

  for (let month = 1; month <= 12; month++) {
    const option = document.createElement("option");
    option.value = String(month);
    option.textContent = `${MONTH_NAMES[month - 1]} (${String(month).padStart(2, "0")})`;
    option.selected = month === state.currentMonth;
    ui.monthSelect.appendChild(option);
  }

  ui.monthSelect.disabled = !state.monthlyClimatology;
  ui.prevMonth.disabled = !state.monthlyClimatology;
  ui.nextMonth.disabled = !state.monthlyClimatology;

  ui.monthSelect.addEventListener("change", event => setClimatologyMonth(Number(event.target.value)));
  ui.prevMonth.addEventListener("click", () => setClimatologyMonth(state.currentMonth - 1));
  ui.nextMonth.addEventListener("click", () => setClimatologyMonth(state.currentMonth + 1));

  const noneWrapper = document.createElement("label");
  noneWrapper.className = "level";
  noneWrapper.htmlFor = "level-none";
  noneWrapper.innerHTML = `
    <input id="level-none" name="pressureLevel" type="radio" value="none" ${state.selectedLevel === null ? "checked" : ""}>
    <span class="swatch" style="background:#6f7780"></span>
    <span>None</span>
  `;
  ui.levelControls.appendChild(noneWrapper);
  noneWrapper.querySelector("input").addEventListener("change", event => {
    if (event.target.checked) setSelectedLevel(null);
  });

  const surfaceWrapper = document.createElement("label");
  surfaceWrapper.className = "level";
  surfaceWrapper.htmlFor = "level-surface";
  surfaceWrapper.innerHTML = `
    <input id="level-surface" name="pressureLevel" type="radio" value="surface" ${state.selectedLevel === SURFACE_LEVEL ? "checked" : ""}>
    <span class="swatch" style="background:#${levelColors[SURFACE_LEVEL].toString(16).padStart(6, "0")}"></span>
    <span>Surface</span>
  `;
  ui.levelControls.appendChild(surfaceWrapper);
  surfaceWrapper.querySelector("input").addEventListener("change", event => {
    if (event.target.checked) setSelectedLevel(SURFACE_LEVEL);
  });

  for (const level of state.pressureData.levels_hPa) {
    const id = `level-${level}`;
    const wrapper = document.createElement("label");
    wrapper.className = "level";
    wrapper.htmlFor = id;
    wrapper.innerHTML = `
      <input id="${id}" name="pressureLevel" type="radio" value="${level}" ${level === state.selectedLevel ? "checked" : ""}>
      <span class="swatch" style="background:#${(levelColors[level] ?? 0xffffff).toString(16).padStart(6, "0")}"></span>
      <span>${level} hPa</span>
    `;
    ui.levelControls.appendChild(wrapper);

    wrapper.querySelector("input").addEventListener("change", event => {
      if (event.target.checked) setSelectedLevel(level);
    });
  }

  ui.showWind.addEventListener("change", event => {
    state.showWind = event.target.checked;
    for (const [level, group] of state.windGroups.entries()) {
      group.visible = state.showWind && (state.pressureMeshes.get(level)?.visible ?? false);
    }
  });

  document.getElementById("resetView").addEventListener("click", resetCamera);
  document.getElementById("viewTop").addEventListener("click", setTopDownCamera);
  document.getElementById("dragRotate").addEventListener("click", () => setDragMode("rotate"));
  document.getElementById("dragPan").addEventListener("click", () => setDragMode("pan"));
}

function updateStatus() {
  ui.dataAttribution.innerHTML = `All atmospheric data are from <a href="https://psl.noaa.gov/data/reanalysis/" target="_blank" rel="noopener noreferrer">NCEP/NCAR Reanalysis</a>.`;
}

function showFatalError(error) {
  ui.dataAttribution.innerHTML = `<span class="warning">${escapeHTML(error?.message ?? error)}. Use http://localhost instead of opening file:// directly when loading local scientific JSON data.</span>`;
}

function animate() {
  requestAnimationFrame(animate);
  updateWindAnimation(performance.now() * 0.001);
  state.controls.update();
  state.renderer.render(state.scene, state.camera);
  state.labelRenderer.render(state.scene, state.camera);
}

function project(lon, lat, elevationMeters) {
  const xMeters = (lon - LON0) * Math.cos(THREE.MathUtils.degToRad(LAT0)) * METERS_PER_DEGREE;
  const yMeters = (lat - LAT0) * METERS_PER_DEGREE;
  return {
    x: xMeters * WORLD_SCALE,
    y: yMeters * WORLD_SCALE,
    z: elevationMeters * Z_SCALE * state.verticalExaggeration
  };
}

function syntheticElevation(lon, lat) {
  let h = 80;

  h += gaussian(lon, lat, 86, 33, 17, 8.5, 4100);   // Tibetan Plateau
  h += gaussian(lon, lat, 78, 34, 10, 5.4, 2300);   // Kunlun / Pamir edge
  h += gaussian(lon, lat, 92, 36.5, 11, 3.4, 1800); // Qilian / northern plateau
  h += gaussian(lon, lat, 81, 42, 10, 3.4, 2600);   // Tianshan
  h += gaussian(lon, lat, 88, 28.6, 19, 1.8, 4300); // Himalaya ridge
  h += gaussian(lon, lat, 103, 29, 5.5, 4.2, 1800); // Hengduan ranges
  h += gaussian(lon, lat, 106, 45, 16, 7.5, 1150);  // Mongolian Plateau
  h += gaussian(lon, lat, 123, 43, 8, 4, 700);      // NE China highlands
  h += gaussian(lon, lat, 138, 37, 5.4, 7, 1050);   // Japan arc
  h += gaussian(lon, lat, 121, 24, 2.1, 2.2, 1600); // Taiwan
  h += gaussian(lon, lat, 115, 35, 13, 5, -260);    // North China Plain
  h += gaussian(lon, lat, 128, 38, 9, 6, -2200);    // Yellow Sea / Korea Bay
  h += gaussian(lon, lat, 135, 42, 12, 7, -3200);   // Japan Sea
  h += gaussian(lon, lat, 121, 19, 12, 5, -2600);   // South China Sea
  h += 120 * Math.sin(lon * 0.35) * Math.cos(lat * 0.5);

  return Math.max(-4200, Math.min(7600, h));
}

function terrainColor(elevation, isLand = true) {
  const stops = isLand ? [
    [0, new THREE.Color(0x6b9a61)],
    [700, new THREE.Color(0x86ad62)],
    [1800, new THREE.Color(0xc0ad67)],
    [3600, new THREE.Color(0xb98d55)],
    [5200, new THREE.Color(0xb8b6ad)],
    [7600, new THREE.Color(0xf2f1e8)]
  ] : [
    [-9300, new THREE.Color(0x14365a)],
    [-4200, new THREE.Color(0x1e557b)],
    [-1200, new THREE.Color(0x2f7ea1)],
    [-80, new THREE.Color(0x58b3d0)]
  ];

  for (let i = 0; i < stops.length - 1; i++) {
    const [aValue, aColor] = stops[i];
    const [bValue, bColor] = stops[i + 1];
    if (elevation <= bValue) {
      const t = THREE.MathUtils.clamp((elevation - aValue) / (bValue - aValue), 0, 1);
      return aColor.clone().lerp(bColor, smoothstep(t));
    }
  }
  return stops.at(-1)[1].clone();
}

function resamplePressureToTerrain(level) {
  const terrain = state.terrainData;
  const pressure = state.pressureData;
  const grid = pressure.z_m[String(level)];

  if (terrain.lon.length === pressure.lon.length && terrain.lat.length === pressure.lat.length) {
    return grid;
  }

  return terrain.lat.map(lat => terrain.lon.map(lon => sampleGrid(pressure.lon, pressure.lat, grid, lon, lat)));
}

function pressureRenderGrid(level) {
  const key = String(level);
  if (state.pressureRenderGridCache.has(key)) return state.pressureRenderGridCache.get(key);

  const sourceLon = state.pressureData.lon;
  const sourceLat = state.pressureData.lat;
  const sourceGrid = state.pressureData.z_m[key];
  const lon = linspace(LON_MIN, LON_MAX, PRESSURE_RENDER_NX);
  const lat = linspace(LAT_MIN, LAT_MAX, PRESSURE_RENDER_NY);
  const z_m = lat.map(phi => lon.map(lambda => sampleGrid(sourceLon, sourceLat, sourceGrid, lambda, phi)));
  const renderGrid = { lon, lat, z_m };
  state.pressureRenderGridCache.set(key, renderGrid);
  return renderGrid;
}

function sampleTerrainAt(lon, lat) {
  return sampleGrid(state.terrainData.lon, state.terrainData.lat, state.terrainData.elevation_m, lon, lat);
}

function sampleDisplayTerrainAt(lon, lat) {
  const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
  if (state.displayTerrainSampleCache.has(key)) return state.displayTerrainSampleCache.get(key);
  const value = displayTerrainElevation(lon, lat, sampleTerrainAt(lon, lat));
  state.displayTerrainSampleCache.set(key, value);
  return value;
}

function pressureVertexIsAboveTerrain(lon, lat, pressureZ, clearanceMeters = 25) {
  return pressureZ >= sampleDisplayTerrainAt(lon, lat) + clearanceMeters;
}

function windPointIsVisible(level, lon, lat, z) {
  if (level === SURFACE_LEVEL) return true;
  return pressureVertexIsAboveTerrain(lon, lat, z, 35);
}

function findValidWindParticleStart(level, lon, lat, zGrid, seed) {
  for (let attempt = 0; attempt < 90; attempt++) {
    const trialSeed = seed + attempt * 53.17;
    const particleLon = THREE.MathUtils.lerp(lon[0], lon[lon.length - 1], fractionalNoise(trialSeed * 1.37));
    const particleLat = THREE.MathUtils.lerp(lat[0], lat[lat.length - 1], fractionalNoise(trialSeed * 2.11));
    const z = sampleGrid(lon, lat, zGrid, particleLon, particleLat);
    if (windPointIsVisible(level, particleLon, particleLat, z)) {
      return { lon: particleLon, lat: particleLat };
    }
  }
  return {
    lon: THREE.MathUtils.lerp(lon[0], lon[lon.length - 1], fractionalNoise(seed * 7.13)),
    lat: THREE.MathUtils.lerp(lat[0], lat[lat.length - 1], fractionalNoise(seed * 9.47))
  };
}

function displayTerrainElevation(lon, lat, elevation) {
  return Math.max(elevation, 0);
}

function isLandPoint(lon, lat) {
  if (!state.countryLandFeatures) return true;
  const key = `${lon.toFixed(3)},${lat.toFixed(3)}`;
  if (state.landMaskCache.has(key)) return state.landMaskCache.get(key);
  const land = state.countryLandFeatures.some(feature => pointInFeature(lon, lat, feature));
  state.landMaskCache.set(key, land);
  return land;
}

function pointInFeature(lon, lat, feature) {
  const bbox = feature.bbox;
  if (lon < bbox.minLon || lon > bbox.maxLon || lat < bbox.minLat || lat > bbox.maxLat) return false;
  const geometry = feature.geometry;
  if (geometry.type === "Polygon") return pointInPolygonGeometry(lon, lat, geometry.coordinates);
  if (geometry.type === "MultiPolygon") {
    return geometry.coordinates.some(polygon => pointInPolygonGeometry(lon, lat, polygon));
  }
  return false;
}

function pointInPolygonGeometry(lon, lat, rings) {
  if (!pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersects = ((yi > lat) !== (yj > lat)) && lon < (xj - xi) * (lat - yi) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function featureBbox(feature) {
  const bbox = { minLon: Infinity, maxLon: -Infinity, minLat: Infinity, maxLat: -Infinity };
  const visit = coordinates => {
    if (typeof coordinates[0] === "number") {
      bbox.minLon = Math.min(bbox.minLon, coordinates[0]);
      bbox.maxLon = Math.max(bbox.maxLon, coordinates[0]);
      bbox.minLat = Math.min(bbox.minLat, coordinates[1]);
      bbox.maxLat = Math.max(bbox.maxLat, coordinates[1]);
      return;
    }
    for (const child of coordinates) visit(child);
  };
  visit(feature.geometry.coordinates);
  return bbox;
}

function interpolateArray(values, index) {
  const clamped = THREE.MathUtils.clamp(index, 0, values.length - 1);
  const i0 = Math.floor(clamped);
  const i1 = Math.min(values.length - 1, i0 + 1);
  const t = clamped - i0;
  return THREE.MathUtils.lerp(values[i0], values[i1], t);
}

function gridMinMax(grid) {
  let min = Infinity;
  let max = -Infinity;
  for (const row of grid) {
    for (const value of row) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  return [min, max];
}

function computeSurfacePressureGrid() {
  const terrain = state.terrainData;
  const p_hPa = terrain.lat.map((_, j) => terrain.lon.map((__, i) => {
    const elevation = Math.max(0, terrain.elevation_m[j][i]);
    return 1013.25 * Math.pow(1 - 2.25577e-5 * Math.min(elevation, 11000), 5.25588);
  }));
  return {
    lon: terrain.lon,
    lat: terrain.lat,
    p_hPa
  };
}

function computeSurfaceWindData() {
  const terrain = state.terrainData;
  const surfacePressure = computeSurfacePressureGrid().p_hPa;
  const uGrid = [];
  const vGrid = [];
  const zGrid = terrain.lat.map((lat, j) => terrain.lon.map((lon, i) => displayTerrainElevation(lon, lat, terrain.elevation_m[j][i])));

  for (let j = 0; j < terrain.lat.length; j++) {
    const uRow = [];
    const vRow = [];
    for (let i = 0; i < terrain.lon.length; i++) {
      const lon = terrain.lon[i];
      const lat = terrain.lat[j];
      const pSurface = surfacePressure[j][i];
      const [lower, upper, t] = bracketingWindLevels(pSurface);
      const uLower = sampleGrid(state.pressureData.lon, state.pressureData.lat, state.pressureData.u_ms[String(lower)], lon, lat);
      const vLower = sampleGrid(state.pressureData.lon, state.pressureData.lat, state.pressureData.v_ms[String(lower)], lon, lat);
      const uUpper = sampleGrid(state.pressureData.lon, state.pressureData.lat, state.pressureData.u_ms[String(upper)], lon, lat);
      const vUpper = sampleGrid(state.pressureData.lon, state.pressureData.lat, state.pressureData.v_ms[String(upper)], lon, lat);
      const roughnessElevation = Math.max(0, terrain.elevation_m[j][i]);
      const roughness = THREE.MathUtils.clamp(0.82 - roughnessElevation / 18000, 0.48, 0.82);
      uRow.push(THREE.MathUtils.lerp(uLower, uUpper, t) * roughness);
      vRow.push(THREE.MathUtils.lerp(vLower, vUpper, t) * roughness);
    }
    uGrid.push(uRow);
    vGrid.push(vRow);
  }

  return {
    lon: terrain.lon,
    lat: terrain.lat,
    uGrid,
    vGrid,
    zGrid
  };
}

function bracketingWindLevels(surfacePressureHpa) {
  if (surfacePressureHpa >= 925) return [1000, 925, THREE.MathUtils.clamp((1000 - surfacePressureHpa) / 75, 0, 1)];
  if (surfacePressureHpa >= 850) return [925, 850, THREE.MathUtils.clamp((925 - surfacePressureHpa) / 75, 0, 1)];
  if (surfacePressureHpa >= 700) return [850, 700, THREE.MathUtils.clamp((850 - surfacePressureHpa) / 150, 0, 1)];
  return [700, 500, THREE.MathUtils.clamp((700 - surfacePressureHpa) / 200, 0, 1)];
}

function selectableLevels() {
  return [SURFACE_LEVEL, ...state.pressureData.levels_hPa];
}

function sampleGrid(lon, lat, grid, x, y) {
  const i = bracketIndex(lon, x);
  const j = bracketIndex(lat, y);
  const x0 = lon[i], x1 = lon[i + 1];
  const y0 = lat[j], y1 = lat[j + 1];
  const tx = (x - x0) / (x1 - x0 || 1);
  const ty = (y - y0) / (y1 - y0 || 1);
  const a = THREE.MathUtils.lerp(grid[j][i], grid[j][i + 1], tx);
  const b = THREE.MathUtils.lerp(grid[j + 1][i], grid[j + 1][i + 1], tx);
  return THREE.MathUtils.lerp(a, b, ty);
}

function bracketIndex(values, value) {
  if (value <= values[0]) return 0;
  if (value >= values[values.length - 1]) return values.length - 2;
  let low = 0;
  let high = values.length - 1;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (values[mid] <= value) low = mid;
    else high = mid;
  }
  return low;
}

function setCamera(x, y, z, tx, ty, tz) {
  useCamera(state.perspectiveCamera);
  state.camera.position.set(x, y, z);
  state.controls.target.set(tx, ty, tz);
  state.controls.update();
}

function useCamera(camera) {
  if (state.camera === camera) return;
  state.camera = camera;
  state.controls.object = camera;
  updateCameraProjection();
}

function updateCameraProjection() {
  const aspect = window.innerWidth / window.innerHeight;
  if (state.perspectiveCamera) {
    state.perspectiveCamera.aspect = aspect;
    state.perspectiveCamera.updateProjectionMatrix();
  }
  if (state.topDownCamera) {
    const halfHeight = TOP_DOWN_VIEW_HEIGHT / 2;
    const halfWidth = halfHeight * aspect;
    state.topDownCamera.left = -halfWidth;
    state.topDownCamera.right = halfWidth;
    state.topDownCamera.top = halfHeight;
    state.topDownCamera.bottom = -halfHeight;
    state.topDownCamera.updateProjectionMatrix();
  }
}

function setDragMode(mode) {
  state.dragMode = mode;
  state.controls.mouseButtons.LEFT = mode === "pan" ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  state.controls.mouseButtons.RIGHT = mode === "pan" ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  state.controls.touches.ONE = mode === "pan" ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  document.getElementById("dragRotate")?.classList.toggle("active", mode === "rotate");
  document.getElementById("dragPan")?.classList.toggle("active", mode === "pan");
  state.controls.update();
}

function focusTerrainAtPointer(event) {
  if (!state.terrainMesh) return;
  const rect = state.renderer.domElement.getBoundingClientRect();
  const pointer = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1
  );
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(pointer, state.camera);
  const hit = raycaster.intersectObject(state.terrainMesh, false)[0];
  if (!hit) return;

  const oldTarget = state.controls.target.clone();
  const newTarget = hit.point.clone();
  const offset = state.camera.position.clone().sub(oldTarget);
  state.controls.target.copy(newTarget);
  state.camera.position.copy(newTarget).add(offset);
  state.controls.update();
}

function dollyCamera(factor) {
  const offset = state.camera.position.clone().sub(state.controls.target);
  const nextLength = THREE.MathUtils.clamp(
    offset.length() * factor,
    state.controls.minDistance,
    state.controls.maxDistance
  );
  offset.setLength(nextLength);
  state.camera.position.copy(state.controls.target).add(offset);
  state.controls.update();
}

function panCamera(dx, dy) {
  const distance = state.camera.position.distanceTo(state.controls.target);
  const amount = Math.max(0.18, distance * 0.075);
  const forward = state.controls.target.clone().sub(state.camera.position).normalize();
  const right = new THREE.Vector3().crossVectors(forward, state.camera.up).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();
  const delta = right.multiplyScalar(dx * amount).add(up.multiplyScalar(dy * amount));
  state.camera.position.add(delta);
  state.controls.target.add(delta);
  state.controls.update();
}

function disposeObject(object) {
  if (!object) return;
  object.parent?.remove(object);
  object.traverse?.(child => {
    child.geometry?.dispose?.();
    if (Array.isArray(child.material)) child.material.forEach(material => material.dispose?.());
    else child.material?.dispose?.();
  });
  object.geometry?.dispose?.();
  if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
  else object.material?.dispose?.();
}

function disposeMapObjects(map) {
  for (const object of map.values()) {
    disposeObject(object);
  }
  map.clear();
}

function gaussian(x, y, cx, cy, sx, sy, amplitude) {
  const dx = (x - cx) / sx;
  const dy = (y - cy) / sy;
  return amplitude * Math.exp(-0.5 * (dx * dx + dy * dy));
}

function fractionalNoise(value) {
  const raw = Math.sin(value * 12.9898) * 43758.5453;
  return raw - Math.floor(raw);
}

function linspace(min, max, count) {
  return Array.from({ length: count }, (_, i) => min + (max - min) * i / (count - 1));
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));
}
