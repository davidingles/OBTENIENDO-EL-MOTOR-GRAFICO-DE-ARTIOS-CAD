/**
 * ARTIOS 3D ENGINE — Aplicación Principal (Renderizador 3D Three.js + Visor CAD 2D)
 * Motor gráfico paramétrico de packaging de cartón a escala 1:1 en milímetros (mm).
 * Incluye:
 *  - Subdivisión de malla con Hendido Chafado / Hundido por ambas caras en las líneas rojas
 *  - Ejes de rotación en el centro exacto del espesor (z = 0)
 *  - Exportación nativa .GLB para Blender (escala 1:1 en mm) con jerarquía de pivotes y Animación de plegado
 */

(function () {
  'use strict';

  const kraftBoard = DielineEngine.ARTIOS_BOARDS.find(b => b.id === 'M-125B');
  const MATERIAL_FINISHES = [
    {...kraftBoard, id: 'WHITE-WHITE', name: 'Blanco por fuera y por dentro', surfaceTex: null, innerTex: null, colorHex: 0xffffff, innerColorHex: 0xffffff},
    {...kraftBoard, id: 'W-175B', name: 'Blanco por fuera y marrón por dentro', surfaceTex: null, innerTex: null, colorHex: 0xffffff, innerColorHex: 0xcfa778},
    {...kraftBoard, id: 'M-125B', name: 'Marrón por fuera y por dentro', surfaceTex: null, innerTex: null, colorHex: 0xcfa778, innerColorHex: 0xcfa778}
  ];

  function resolveMaterialFinish(id) {
    const finish = MATERIAL_FINISHES.find(b => b.id === id);
    if (finish) return finish;
    const old = DielineEngine.ARTIOS_BOARDS.find(b => b.id === id);
    const isWhite = color => {
      const hex = parseInt((color || '#000000').slice(1), 16);
      return ((hex >> 16) + ((hex >> 8) & 255) + (hex & 255)) / 3 > 185;
    };
    return old && isWhite(old.outerColor)
      ? MATERIAL_FINISHES[isWhite(old.innerColor) ? 0 : 1]
      : MATERIAL_FINISHES[2];
  }

  /**
   * Evalúa expresiones aritméticas simples (p. ej. "9,6 * 10", "100 / 2", "(20 + 5) * 2")
   * sin usar eval(), aceptando coma o punto decimal.
   */
  function parseMathValue(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
    if (typeof raw !== 'string') return NaN;
    const cleaned = raw.trim().replace(/,/g, '.').replace(/×/g, '*').replace(/÷/g, '/');
    if (!cleaned) return NaN;
    const tokens = [];
    let i = 0;
    while (i < cleaned.length) {
      const ch = cleaned[i];
      if (/\s/.test(ch)) { i++; continue; }
      if ('+-*/()'.includes(ch)) { tokens.push(ch); i++; continue; }
      if (/[\d.]/.test(ch)) {
        let num = '';
        while (i < cleaned.length && /[\d.]/.test(cleaned[i])) num += cleaned[i++];
        const n = Number(num);
        if (!Number.isFinite(n)) return NaN;
        tokens.push(n);
        continue;
      }
      return NaN;
    }
    let pos = 0;
    const parseExpr = () => {
      let val = parseTerm();
      while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
        const op = tokens[pos++];
        const rhs = parseTerm();
        val = op === '+' ? val + rhs : val - rhs;
      }
      return val;
    };
    const parseTerm = () => {
      let val = parseFactor();
      while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
        const op = tokens[pos++];
        const rhs = parseFactor();
        if (op === '/' && rhs === 0) return NaN;
        val = op === '*' ? val * rhs : val / rhs;
      }
      return val;
    };
    const parseFactor = () => {
      if (tokens[pos] === '+') { pos++; return parseFactor(); }
      if (tokens[pos] === '-') { pos++; return -parseFactor(); }
      if (tokens[pos] === '(') {
        pos++;
        const val = parseExpr();
        if (tokens[pos] !== ')') return NaN;
        pos++;
        return val;
      }
      const tok = tokens[pos++];
      return typeof tok === 'number' ? tok : NaN;
    };
    const result = parseExpr();
    return pos === tokens.length && Number.isFinite(result) ? result : NaN;
  }

  // ============================================================================
  // ESTADO GLOBAL DE LA APLICACIÓN
  // ============================================================================
  const state = {
    svgText: '',
    fileName: 'Rollover hinged lid mailer box dieline',
    baseDieline: null,      // Modelo base sin deformar para el redimensionador paramétrico 60 FPS
    dieline: null,          // Resultado actual (escalado o FEFCO) en 2D y 3D
    activeFefcoEntry: null, // Si el modelo cargado pertenece al catálogo de 2,148 modelos
    paramL: 315,            // Largo paramétrico actual (mm)
    paramW: 202,            // Ancho paramétrico actual (mm)
    paramH: 62,             // Alto paramétrico actual (mm)
    unit: 'mm',             // 'mm' | 'in'
    solverAvailable: false,
    solverPending: false,
    activePart: 'standard', // 'standard' | 'thumb_notch' | 'tab_lock' | 'handle' | 'tear_strip' | 'side_locks' | 'double_flaps' | 'windows'
    partParams: {},         // Última configuración usada por cada tipo de pieza
    appliedParts: [],       // Historial de piezas confirmadas con 'Listo' en distintas áreas
    selectingChamferFlaps: false,
    draftPart: null,        // Pieza actualmente en edición antes de pulsar 'Listo'
    partTargetFaceId: null, // Área seleccionada a la que se aplica la pieza activa
    partHoverFaceId: null,  // Para resaltar el área afectada en 2D al pasar el cursor sobre la tarjeta
    activeTab: 'basic',     // 'dielines' | 'basic' | 'details' | 'parts' | 'info' | 'more'
    selectedExportFormat: 'svg', // 'ai' | 'pdf' | 'dxf' | 'svg' | 'glb' | 'png'
    toolMode: 'select',     // 'select' | 'pan'
    showBleed: false,        // Línea verde de sangrado
    bleedMm: 0,             // Sangrado en mm
    showDimensions: true,   // Cotas 2D
    dimensionDisplayMode: 'main', // 'none' | 'main' | 'all' (3 estados solicitados)
    showAreaLabels: true,   // Mostrar / ocultar nombres de las áreas
    dimensionLabelScale: 1, // Escala del tamaño de texto de cotas en canvas
    areaLabelScale: 1,      // Escala del tamaño de texto de nombres de áreas
    pickingDimensionArea: null, // 'L' | 'W' | 'H' cuando se pulsa el icono de la diana
    activeDimType: 'L',     // 'L' | 'W' | 'H' | 'Libre' tipo de cota activo en herramienta acotar
    symmetryLinks: {},
    openParamsValues: {},   // Valores de Details
    fefcoFilter: 'ALL',
    catalogCategory: 'FAVORITES',
    selectedBoardFilter: 'C1',
    fefcoSearch: '',
    boardId: 'M-125B',      // Cartón seleccionado de la base de datos ArtiosCAD
    caliper: 1.5,           // C1 confirmado por el usuario
    boardCode: 'C1',
    canAddToLibrary: false,
    insideLoss: 1.5,        // Pérdida interior de plegado (mm)
    outsideGain: 1.5,       // Ganancia exterior de plegado (mm)
    flute: 'B',
    // Parámetros del Hendido Chafado (Crushed Crease Channel en líneas rojas por ambas caras)
    crushDepthRatio: 0.72,  // 72% de compresión del espesor en la línea roja (ambas caras se hunden hacia z=0)
    creaseWidthFactor: 1.25,// Anchura de la zona chafada a cada lado = 1.25 * espesor (mm)
    masterFold: 0.75,       // Progreso global de plegado (0.0 a 1.0)
    isPlaying: false,
    playDirection: 1,
    playSpeed: 0.38,        // Velocidad de animación
    standUpBox: true,       // Posicionar caja de pie sobre la base en 3D
    showWireframe: false,
    showCreaseLines3D: false,// Desactivado por defecto para apreciar limpio el surco chafado 3D
    showCutLines3D: false,
    showDimensions3D: false,
    showGrid: true,
    selectedFaceId: null,
    selectedFaceIds: [],
    hoveredFaceId: null,
    viewMode: 'split',      // 'split' | '3d' | '2d'
    customArtworkTex: null,
    customArtworkFlipY: false,
    artwork: null,
    artworks: [],
    activeArtworkIndex: -1,
    artworkEditing: false,
    hingeAngles: {},
    customHingeTargetAngles: {},
    selectedHinges: new Set(),
    hingeSelectionMode: false,
    pickingBaseMode: false,
    pickingSupportMode: false,
    foldOrderSteps: 0,
    activeFoldOrderStep: null,
    customFoldOrder: {},
    customFoldOrderCleared: false,
    foldSequenceMode: 'phased',
    view2D: {
      zoom: 1,
      panX: 0,
      panY: 0,
      isDragging: false,
      lastX: 0,
      lastY: 0,
      showLabels: true,
      showFaces: true,
      showCota: true
    }
  };

  // Referencias Three.js
  let scene, camera, renderer, controls;
  let rootBoxGroup = null;
  let dielineRootGroup = null;
  let bboxHelperGroup = null;
  let gridHelper = null;
  let shadowPlane = null;
  let raycaster = null;
  let mouse = null;

  // Mapas de objetos 3D
  const pivotMap = new Map();    // hingeId -> { pivotGroup, axis3d, basePos, hinge, childFace, parentFace }
  const faceMeshMap = new Map(); // faceId -> { mesh, cutOutline, creaseLines, face }
  const textureCache = new Map();
  const textureLoads = new Map();

  // Materiales compartidos
  let matOuterFace = null;
  let matInnerFace = null;
  let matCutEdge = null;
  let matCreaseCore = null;

  // Historial global de acciones (Ctrl + Z y Ctrl + Alt + Z)
  let vectorHistory = [];
  let vectorRedo = [];
  const vectorClone = value => JSON.parse(JSON.stringify(value));

  function captureUndoState() {
    return vectorClone({model: state.dieline, artworkLayouts: getArtworkList().map(a => ({id:a.id, centerX:a.centerX, centerY:a.centerY, rotation:a.rotation})), parameters: {
      baseDieline: state.baseDieline, parametricDieline: state.parametricDieline,
      paramL: state.paramL, paramW: state.paramW, paramH: state.paramH,
      openParamsValues: state.openParamsValues, activePart: state.activePart,
      partParams: state.partParams, appliedParts: state.appliedParts,
      draftPart: state.draftPart, partTargetFaceId: state.partTargetFaceId,
      boardId: state.boardId, caliper: state.caliper,
      hingeAngles: state.hingeAngles, masterFold: state.masterFold
    }});
  }

  function restoreUndoState(snapshot) {
    for (const layout of snapshot.artworkLayouts || []) {
      const artwork = getArtworkList().find(a => a.id === layout.id);
      if (artwork) Object.assign(artwork, layout);
    }
    displayVectorModel(snapshot.model);
    Object.assign(state, snapshot.parameters);
    syncParametricInputsUI({boxDimensionsMm: {
      length: state.paramL, width: state.paramW, depth: state.paramH
    }});
    setMasterFold(state.masterFold);
    vectorRefreshControls();
    render2FDieline();
  }

  function recordUndoState() {
    if (!state.dieline) return;
    vectorHistory.push(captureUndoState());
    if (vectorHistory.length > 50) vectorHistory.shift();
    vectorRedo = [];
    if (typeof markModelModified === 'function') markModelModified();
    if (typeof vectorRefreshControls === 'function') vectorRefreshControls();
  }

  function handleUndo() {
    if (!vectorHistory.length) {
      if (typeof vectorMessage === 'function') vectorMessage('No hay más cambios para deshacer.');
      return;
    }
    vectorRedo.push(captureUndoState());
    vectorDraft = null;
    vectorSelection = null;
    const prev = vectorHistory.pop();
    restoreUndoState(prev);
    if (typeof vectorMessage === 'function') vectorMessage('Cambio deshecho (Ctrl + Z).');
  }

  function handleRedo() {
    if (!vectorRedo.length) {
      if (typeof vectorMessage === 'function') vectorMessage('No hay más cambios para rehacer.');
      return;
    }
    vectorHistory.push(captureUndoState());
    vectorDraft = null;
    vectorSelection = null;
    const next = vectorRedo.pop();
    restoreUndoState(next);
    if (typeof vectorMessage === 'function') vectorMessage('Cambio rehecho (Ctrl + Alt + Z).');
  }

  function distPointToSegment(p, a, b) {
    if (!p || !a || !b) return Infinity;
    const dx = b.x - a.x, dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    const target = e.target;
    const isInput = target && (target.isContentEditable || target.tagName === 'TEXTAREA' ||
      (target.tagName === 'INPUT' && !['number', 'range', 'button', 'checkbox', 'radio'].includes(target.type || 'text')));
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      if (isInput) return;
      e.preventDefault();
      if (e.altKey || e.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
      if (isInput) return;
      e.preventDefault();
      handleRedo();
    }
  }, {capture: true});

  // ============================================================================
  // INICIALIZACIÓN
  // ============================================================================
  window.addEventListener('DOMContentLoaded', () => {
    initUIControls();
    initThreeJS();
    init2DCanvasInteractions();
    userLibraryReady = loadUserLibrary();

    // Iniciar con un archivo nuevo listo para dibujar (archivo-nuevo) y aspecto CAD
    startNewBlankFile();

    requestAnimationFrame(animateLoop);
  });

  window.addEventListener('beforeunload', (e) => {
    if (typeof hasUnsavedChanges === 'function' && hasUnsavedChanges()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ============================================================================
  // CONFIGURACIÓN DE THREE.JS (ESCENA, ILUMINACIÓN PBR, CÁMARA Y SOMBRAS)
  // ============================================================================
  let needs3DRender = true;
  function mark3DDirty() {
    needs3DRender = true;
  }

  function initThreeJS() {
    const container = document.getElementById('viewport-3d');
    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(isDarkTheme() ? 0x0d131d : 0xf1f3f6);

    camera = new THREE.PerspectiveCamera(38, width / height, 1, 15000);
    camera.position.set(360, 290, 420);

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance'
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;

    container.appendChild(renderer.domElement);

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.maxDistance = 4500;
    controls.minDistance = 10;
    controls.target.set(0, 45, 0);
    if (typeof controls.addEventListener === 'function') controls.addEventListener('change', mark3DDirty);
    mark3DDirty();

    // Iluminación de estudio CAD rasante para resaltar los surcos chafados del hendido
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x263040, 0.64);
    hemiLight.position.set(0, 600, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfffcf5, 0.88);
    keyLight.position.set(380, 650, 440);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 50;
    keyLight.shadow.camera.far = 2200;
    const d = 550;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0004;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xdbe8ff, 0.44);
    fillLight.position.set(-420, 320, -350);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffeacc, 0.32);
    rimLight.position.set(0, -380, 280);
    scene.add(rimLight);

    update3DGridTheme(isDarkTheme());

    const planeGeo = new THREE.PlaneGeometry(2500, 2500);
    const planeMat = new THREE.ShadowMaterial({ opacity: 0.34 });
    shadowPlane = new THREE.Mesh(planeGeo, planeMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0;
    shadowPlane.receiveShadow = true;
    scene.add(shadowPlane);

    rootBoxGroup = new THREE.Group();
    rootBoxGroup.name = 'ArtiosCAD_Packaging_Root';
    scene.add(rootBoxGroup);

    bboxHelperGroup = new THREE.Group();
    scene.add(bboxHelperGroup);

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();

    renderer.domElement.addEventListener('pointermove', on3DPointerMove);
    renderer.domElement.addEventListener('pointerdown', on3DPointerDown);

    window.addEventListener('resize', onWindowResize);
  }

  function onWindowResize() {
    const container3D = document.getElementById('viewport-3d');
    if (container3D && renderer && camera) {
      const w = container3D.clientWidth;
      const h = container3D.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        fitCameraToModel(true, true);
        mark3DDirty();
      }
    }
    render2FDieline();
  }

  // ============================================================================
  // CARGA DE TEXTURAS EXTRAÍDAS DE ESKO ARTIOSCAD 12.0
  // ============================================================================
  function getArtiosTexture(fileName, repeatX = 1, repeatY = 1) {
    const cacheKey = `${fileName}_${repeatX}_${repeatY}`;
    if (textureCache.has(cacheKey)) {
      return textureCache.get(cacheKey);
    }

    const loader = new THREE.TextureLoader();
    const dataUri = (window.ARTIOS_TEXTURES && window.ARTIOS_TEXTURES[fileName])
      ? window.ARTIOS_TEXTURES[fileName]
      : fileName === 'corrugado.png' ? 'assets/corrugado.png' : `assets/textures/${fileName}`;

    let resolveLoad, rejectLoad;
    const loaded = new Promise((resolve, reject) => { resolveLoad = resolve; rejectLoad = reject; });
    // Keep a rejected load available to the exporter without an unhandled rejection.
    loaded.catch(() => {});
    const tex = loader.load(dataUri, () => {
      tex.needsUpdate = true;
      resolveLoad();
      if (state.artwork && state.dieline) { refreshArtworkAtlas(state.dieline); render2FDieline(); }
    }, undefined, () => rejectLoad(new Error('No se pudo cargar la textura: ' + fileName)));
    textureLoads.set(tex, loaded);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.encoding = THREE.sRGBEncoding;
    if (renderer) {
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }

    textureCache.set(cacheKey, tex);
    return tex;
  }

  function buildBoardMaterials() {
    if (state.artwork && artworkImage) refreshArtworkAtlas(state.dieline);
    const board = resolveMaterialFinish(state.boardId);

    // 1. Material Cara Exterior:
    // Color liso (marrón liso o blanco liso) sin texturas. Si el usuario sube una imagen, se mapea la textura del arte.
    matOuterFace = new THREE.MeshStandardMaterial({
      name: 'Carton_Cara_Exterior',
      map: state.customArtworkTex ? state.customArtworkTex : null,
      color: state.customArtworkTex ? 0xffffff : board.colorHex,
      vertexColors: false,
      roughness: state.customArtworkTex ? 0.55 : 0.85,
      metalness: 0.0,
      wireframe: state.showWireframe
    });

    // 2. Material Cara Interior:
    // Color liso (blanco o marrón) sin texturas
    matInnerFace = new THREE.MeshStandardMaterial({
      name: 'Carton_Cara_Interior',
      map: null,
      color: board.innerColorHex,
      vertexColors: false,
      roughness: 0.85,
      metalness: 0.0,
      wireframe: state.showWireframe
    });

    // Flutes run along vertical Y in the flat dieline. Edge UVs sample X/Z.
    const corrugated = getArtiosTexture('corrugado.png');
    corrugated.wrapT = THREE.ClampToEdgeWrapping;
    corrugated.name = 'Corrugado';
    matCutEdge = new THREE.MeshStandardMaterial({
      name: 'Carton_Canto_Cortado',
      map: corrugated,
      color: 0xffffff,
      vertexColors: false,
      roughness: 0.90,
      metalness: 0.0,
      wireframe: state.showWireframe
    });

    // 4. Material del Núcleo Comprimido de la Bisagra en z = 0 (color liso)
    const baseCol = new THREE.Color(board.colorHex).multiplyScalar(0.85);
    matCreaseCore = new THREE.MeshStandardMaterial({
      name: 'Carton_Hendido_Nucleo',
      map: null,
      color: baseCol,
      roughness: 0.90,
      metalness: 0.0,
      wireframe: state.showWireframe
    });

    return [matOuterFace, matInnerFace, matCutEdge];
  }

  // ============================================================================
  // PROCESAMIENTO DEL ARCHIVO SVG, MODELOS FEFCO Y REDIMENSIONAMIENTO PARAMÉTRICO
  // ============================================================================
  let livePacdoraTimer = null;
  let resizeRevision = 0;
  let modelRevision = 0;
  let catalogLimit = 60;

  function syncParametricInputsUI(model) {
    if (!model || !model.boxDimensionsMm) return;
    state.paramL = +(model.boxDimensionsMm.length || 200).toFixed(1);
    state.paramW = +(model.boxDimensionsMm.width || 150).toFixed(1);
    state.paramH = +(model.boxDimensionsMm.depth || 100).toFixed(1);

    const setPair = (numId, sliderId, val) => {
      const nEl = document.getElementById(numId);
      const sEl = document.getElementById(sliderId);
      if (nEl && document.activeElement !== nEl) nEl.value = val;
      if (sEl) sEl.value = Math.min(parseFloat(sEl.max) || 1200, val);
    };
    setPair('param-l-num', 'param-l-slider', state.paramL);
    setPair('param-w-num', 'param-w-slider', state.paramW);
    setPair('param-h-num', 'param-h-slider', state.paramH);
    for (const [id, value] of [['input-length', state.paramL], ['input-width', state.paramW], ['input-height', state.paramH]]) {
      const input = document.getElementById(id);
      if (input) input.value = value;
    }
  }

  function syncFoldOrderToDieline(markModified = false) {
    const payload = {
      steps: state.foldOrderSteps || 0,
      map: { ...(state.customFoldOrder || {}) },
      targetAngles: { ...(state.customHingeTargetAngles || {}) }
    };
    if (state.dieline) state.dieline.foldOrder = payload;
    if (state.baseDieline) state.baseDieline.foldOrder = JSON.parse(JSON.stringify(payload));
    if (state.parametricDieline) state.parametricDieline.foldOrder = JSON.parse(JSON.stringify(payload));
    if (markModified && state.dieline) {
      state.isModelModified = true;
      if (typeof updateHeaderActiveModelUI === 'function') updateHeaderActiveModelUI();
    }
  }

  function getFacesForFoldStep(step) {
    const faceIds = [];
    for (const [fid, st] of Object.entries(state.customFoldOrder || {})) {
      if (st === step) faceIds.push(fid);
    }
    return faceIds;
  }

  function moveFoldOrderStep(fromStep, toStep) {
    const total = state.foldOrderSteps || 0;
    if (fromStep < 1 || fromStep > total || toStep < 1 || toStep > total || fromStep === toStep) return;
    const nextOrder = {};
    for (const [fid, st] of Object.entries(state.customFoldOrder || {})) {
      if (st === fromStep) nextOrder[fid] = toStep;
      else if (st === toStep) nextOrder[fid] = fromStep;
      else nextOrder[fid] = st;
    }
    state.customFoldOrder = nextOrder;
    if (state.activeFoldOrderStep === fromStep) state.activeFoldOrderStep = toStep;
    else if (state.activeFoldOrderStep === toStep) state.activeFoldOrderStep = fromStep;
    syncFoldOrderToDieline(true);
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
  }

  function toggleFaceInActiveFoldStep(faceId) {
    if (!state.activeFoldOrderStep || faceId === null || faceId === undefined) return false;
    if (String(faceId) === String(state.dieline?.rootFaceId)) return false;
    if (state.customFoldOrder[faceId] === state.activeFoldOrderStep) {
      delete state.customFoldOrder[faceId];
    } else {
      state.customFoldOrder[faceId] = state.activeFoldOrderStep;
    }
    state.customFoldOrderCleared = false;
    syncFoldOrderToDieline(true);
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
    return true;
  }

  function startFoldOrderFlow() {
    if (state.activeFoldOrderStep) {
      finishFoldOrderFlow();
      return;
    }
    state.hingeSelectionMode = false;
    updateHingeSelectionUI();
    resetPickModes();
    state.customFoldOrderCleared = false;
    if (!state.foldOrderSteps || state.foldOrderSteps < 1) {
      state.foldOrderSteps = 1;
      state.activeFoldOrderStep = 1;
    } else {
      const lastHasFaces = getFacesForFoldStep(state.foldOrderSteps).length > 0;
      if (lastHasFaces) {
        state.foldOrderSteps += 1;
      }
      state.activeFoldOrderStep = state.foldOrderSteps;
    }
    const c2d = document.getElementById('canvas-2d');
    if (c2d) c2d.style.cursor = 'crosshair';
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
  }

  function advanceNextFoldStep() {
    state.hingeSelectionMode = false;
    updateHingeSelectionUI();
    resetPickModes();
    state.customFoldOrderCleared = false;
    state.foldOrderSteps = (state.foldOrderSteps || 0) + 1;
    state.activeFoldOrderStep = state.foldOrderSteps;
    const c2d = document.getElementById('canvas-2d');
    if (c2d) c2d.style.cursor = 'crosshair';
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
  }

  function finishFoldOrderFlow() {
    while (state.foldOrderSteps > 0 && getFacesForFoldStep(state.foldOrderSteps).length === 0) {
      state.foldOrderSteps -= 1;
    }
    state.activeFoldOrderStep = null;
    const c2d = document.getElementById('canvas-2d');
    if (c2d) c2d.style.cursor = '';
    syncFoldOrderToDieline(false);
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
  }

  function deleteFoldOrderStep(stepToRemove) {
    const nextOrder = {};
    for (const [fid, st] of Object.entries(state.customFoldOrder || {})) {
      if (st < stepToRemove) nextOrder[fid] = st;
      else if (st > stepToRemove) nextOrder[fid] = st - 1;
    }
    state.customFoldOrder = nextOrder;
    state.foldOrderSteps = Math.max(0, (state.foldOrderSteps || 0) - 1);
    if (state.activeFoldOrderStep === stepToRemove) {
      state.activeFoldOrderStep = state.foldOrderSteps > 0 ? Math.min(stepToRemove, state.foldOrderSteps) : null;
    } else if (state.activeFoldOrderStep > stepToRemove) {
      state.activeFoldOrderStep -= 1;
    }
    const c2d = document.getElementById('canvas-2d');
    if (c2d) c2d.style.cursor = state.activeFoldOrderStep ? 'crosshair' : '';
    syncFoldOrderToDieline(true);
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
  }

  function resetFoldOrder() {
    state.foldOrderSteps = 0;
    state.activeFoldOrderStep = null;
    state.customFoldOrder = {};
    state.customFoldOrderCleared = false;
    const c2d = document.getElementById('canvas-2d');
    if (c2d) c2d.style.cursor = '';
    syncFoldOrderToDieline(true);
    renderFoldOrderUI();
    updateSelectionHighlight();
    render2FDieline();
  }

  function renderFoldOrderUI() {
    const container = document.getElementById('fold-order-steps');
    const btnStart = document.getElementById('btn-start-fold-order');
    const btnNext = document.getElementById('btn-next-fold-step');
    const btnFinish = document.getElementById('btn-finish-fold-order');
    const status = document.getElementById('fold-order-status');
    const isEditing = Boolean(state.activeFoldOrderStep);

    if (btnStart) {
      btnStart.classList.toggle('active', isEditing);
      btnStart.textContent = isEditing ? `Editando doblez ${state.activeFoldOrderStep}` : 'Establecer orden';
    }
    if (btnNext) {
      btnNext.classList.toggle('hidden', !isEditing);
    }
    if (btnFinish) {
      btnFinish.classList.toggle('hidden', !isEditing);
    }
    if (status) {
      if (isEditing) {
        const count = getFacesForFoldStep(state.activeFoldOrderStep).length;
        status.innerHTML = `<span style="color:#0284c7;font-weight:600;">Doblez ${state.activeFoldOrderStep} activo:</span> selecciona una o varias caras en 2D o 3D (${count} asignada${count === 1 ? '' : 's'}) y pulsa «Siguiente doblez».`;
      } else if (state.foldOrderSteps > 0) {
        status.innerHTML = `<strong>${state.foldOrderSteps}</strong> doblez${state.foldOrderSteps === 1 ? '' : 'es'} guardado${state.foldOrderSteps === 1 ? '' : 's'}. Usa <strong>↑ / ↓</strong> para cambiar el orden o toca un doblez para editar sus caras.`;
      } else {
        status.textContent = 'Pulsa «Establecer orden», selecciona una o varias caras en 2D o 3D y pulsa «Siguiente doblez» hasta terminar.';
      }
    }

    if (!container) return;
    container.innerHTML = '';
    const faceMap = new Map((state.dieline?.faces || []).map(f => [String(f.id), f]));
    for (let step = 1; step <= state.foldOrderSteps; step++) {
      const fids = getFacesForFoldStep(step);
      const faceNames = fids.map(fid => {
        const f = faceMap.get(String(fid));
        return f ? (f.name || `Cara ${fid}`) : `Cara ${fid}`;
      });
      const row = document.createElement('div');
      row.className = 'fold-order-step-row' + (state.activeFoldOrderStep === step ? ' active' : '');

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'fold-order-step-main';
      mainBtn.title = `Doblez ${step}: pincha para seleccionar o quitar caras en 2D o 3D`;
      mainBtn.innerHTML = `
        <span class="fold-order-step-title">Doblez ${step} (${fids.length})</span>
        <span class="fold-order-step-faces">${faceNames.length ? faceNames.join(', ') : 'Sin caras asignadas'}</span>
      `;
      mainBtn.addEventListener('click', () => {
        state.activeFoldOrderStep = state.activeFoldOrderStep === step ? null : step;
        if (state.activeFoldOrderStep) {
          state.hingeSelectionMode = false;
          updateHingeSelectionUI();
          resetPickModes();
        }
        const c2d = document.getElementById('canvas-2d');
        if (c2d) c2d.style.cursor = state.activeFoldOrderStep ? 'crosshair' : '';
        renderFoldOrderUI();
        updateSelectionHighlight();
        render2FDieline();
      });

      const actions = document.createElement('div');
      actions.className = 'fold-order-step-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'fold-order-icon-btn';
      upBtn.textContent = '↑';
      upBtn.title = `Subir doblez ${step} antes`;
      upBtn.disabled = step === 1;
      upBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveFoldOrderStep(step, step - 1);
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'fold-order-icon-btn';
      downBtn.textContent = '↓';
      downBtn.title = `Bajar doblez ${step} después`;
      downBtn.disabled = step === state.foldOrderSteps;
      downBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        moveFoldOrderStep(step, step + 1);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'fold-order-icon-btn danger';
      delBtn.textContent = '×';
      delBtn.title = `Borrar doblez ${step}`;
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteFoldOrderStep(step);
      });

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(delBtn);
      row.appendChild(mainBtn);
      row.appendChild(actions);
      container.appendChild(row);
    }
  }

  function resetPickModes() {
    state.pickingBaseMode = false;
    state.pickingSupportMode = false;
    const pb = document.getElementById('tool-pick-base');
    if (pb) {
      pb.classList?.remove('active');
      const sp = pb.querySelector?.('span');
      if (sp) sp.textContent = 'Elegir base';
    }
    const ps = document.getElementById('tool-pick-support');
    if (ps) {
      ps.classList?.remove('active');
      const sp = ps.querySelector?.('span');
      if (sp) sp.textContent = 'Seleccionar apoyo';
    }
  }

  async function setBaseFace(faceId) {
    const srcModel = state.baseDieline || state.dieline;
    if (faceId === null || faceId === undefined || !srcModel) return;
    const c2d = document.getElementById('canvas-2d');
    const pickBaseBtn = document.getElementById('tool-pick-base');
    document.body.style.cursor = 'wait';
    if (c2d) { c2d.style.cursor = 'wait'; c2d.style.pointerEvents = 'none'; }
    if (pickBaseBtn) pickBaseBtn.disabled = true;
    await new Promise(r => setTimeout(r, 16));
    try {
      const savedArtworks = state.artworks.length ? state.artworks.map(a => ({ ...a })) : (state.artwork ? [{ ...state.artwork }] : null);
      const savedActiveIdx = state.activeArtworkIndex;
      const model = DielineEngine.setDimensionBaseFace(srcModel, faceId);
      if (typeof DielineEngine.generateOutsideArrowData === 'function') {
        model.outsideArrowData = DielineEngine.generateOutsideArrowData(model);
      }
      resetPickModes();
      applyNewDielineModel(model, state.fileName, false, state.canAddToLibrary, Boolean(srcModel.hasExplicitSupport));
      syncParametricInputsUI(model);
      if (savedArtworks && savedArtworks.length) await restoreArtworkLayers(savedArtworks, savedActiveIdx);
    } catch (error) {
      alert(error.message);
    } finally {
      document.body.style.cursor = '';
      if (c2d) {
        c2d.style.cursor = (state.pickingBaseMode || state.pickingSupportMode) ? 'crosshair' : '';
        c2d.style.pointerEvents = '';
      }
      if (pickBaseBtn) pickBaseBtn.disabled = false;
    }
  }

  async function setSupportFace(faceId) {
    const srcModel = state.baseDieline || state.dieline;
    if (faceId === null || faceId === undefined || !srcModel) return;
    const c2d = document.getElementById('canvas-2d');
    const pickSupportBtn = document.getElementById('tool-pick-support');
    document.body.style.cursor = 'wait';
    if (c2d) { c2d.style.cursor = 'wait'; c2d.style.pointerEvents = 'none'; }
    if (pickSupportBtn) pickSupportBtn.disabled = true;
    await new Promise(r => setTimeout(r, 16));
    try {
      const savedArtworks = state.artworks.length ? state.artworks.map(a => ({ ...a })) : (state.artwork ? [{ ...state.artwork }] : null);
      const savedActiveIdx = state.activeArtworkIndex;
      const model = DielineEngine.rerootDielineModel(srcModel, faceId, { keepDimensionBase: true });
      model.hasExplicitSupport = true;
      resetPickModes();
      applyNewDielineModel(model, state.fileName, true, state.canAddToLibrary, true);
      syncParametricInputsUI(model);
      if (savedArtworks && savedArtworks.length) await restoreArtworkLayers(savedArtworks, savedActiveIdx);
    } catch (error) {
      alert(error.message);
    } finally {
      document.body.style.cursor = '';
      if (c2d) {
        c2d.style.cursor = (state.pickingBaseMode || state.pickingSupportMode) ? 'crosshair' : '';
        c2d.style.pointerEvents = '';
      }
      if (pickSupportBtn) pickSupportBtn.disabled = false;
    }
  }

  function applyNewDielineModel(model, displayTitle, animateIntro = false, allowLibraryAdd = false, preserveSupport = false) {
    const normalized = VectorCAD.normalize(model);
    model = DielineEngine.reconcileDimensionMeasurements(normalized.isPacdoraModel ? DielineEngine.enforceFlapLengthLimit(normalized) : normalized);
    // En todas las cajas tipo B1 americanas, la cara de apoyo por defecto es 'Solapa Inf. 3 (Int.)' (columns[2].botFlap)
    if (!preserveSupport && typeof DielineEngine?.detectB1AmericanBox === 'function' && typeof DielineEngine?.rerootDielineModel === 'function') {
      const b1Info = DielineEngine.detectB1AmericanBox(model);
      const defaultSupportFace = b1Info?.isB1 ? b1Info.columns?.[2]?.botFlap : null;
      if (defaultSupportFace && model.rootFaceId !== defaultSupportFace.id) {
        model = DielineEngine.rerootDielineModel(model, defaultSupportFace.id, { keepDimensionBase: true });
      }
    }
    vectorSelection = null; vectorDraft=null; vectorRedo=[];
    vectorHistory = [];
    clearTimeout(livePacdoraTimer);
    resizeRevision++;
    state.fileName = displayTitle;
    state.canAddToLibrary = false;
    document.getElementById('btn-add-library')?.classList.add('hidden');
    clearArtwork();
    state.baseDieline = model;
    state.dieline = model;
    if (typeof setHeaderActiveModel === 'function') {
      const entry = state.activeFefcoEntry;
      const cleanName = entry
        ? ((entry.userModel || entry.bundledModel)
            ? nombreModelo(entry)
            : `${nombreModelo(entry)}${entry.num ? ' #' + entry.num : ''}`)
        : String(displayTitle || '').replace(/\.[^.]+$/, '');
      setHeaderActiveModel(cleanName, false);
    }
    if (typeof updateEmptyCanvasStartUI === 'function') updateEmptyCanvasStartUI();
    state.openParamsValues = {};
    state.symmetryLinks = {};
    state.activePart = 'standard';
    state.partParams = {};
    state.appliedParts = [];
    state.draftPart = null;
    state.selectingChamferFlaps = false;
    state.partTargetFaceId = null;
    document.getElementById('part-options-dialog')?.close();
    document.querySelectorAll('.part-card').forEach(card => card.classList.toggle('active', card.dataset.partKey === 'standard'));
    state.solverAvailable = true;
    state.selectedFaceId = model.rootFaceId;
    document.getElementById('btn-set-base')?.classList.toggle('hidden',model.isPacdoraModel);

    state.hingeAngles = {};
    const savedFold = model?.foldOrder;
    state.customHingeTargetAngles = savedFold?.targetAngles ? { ...savedFold.targetAngles } : {};
    for (const h of model.hinges) {
      state.hingeAngles[h.id] = 0;
    }
    state.foldOrderSteps = Number(savedFold?.steps) > 0 ? Number(savedFold.steps) : 0;
    state.activeFoldOrderStep = null;
    state.customFoldOrder = savedFold?.map ? { ...savedFold.map } : {};
    state.customFoldOrderCleared = false;
    syncFoldOrderToDieline(false);
    if (typeof renderFoldOrderUI === 'function') renderFoldOrderUI();

    syncParametricInputsUI(model);
    updateDielineInfoUI(model);
    if (typeof updateB1RetranqueosUI === 'function') updateB1RetranqueosUI(model);
    buildHingeSlidersUI(model);
    rebuild3DMesh();
    reset2DView();

    if (animateIntro) {
      state.masterFold = 0;
      setMasterFold(0.75);
      fitCameraToModel(true);
    } else {
      setMasterFold(state.masterFold || 0.75);
      fitCameraToModel(false);
    }
    if (!state.activeFefcoEntry || state.activeFefcoEntry?.userModel || state.activeFefcoEntry?.bundledModel) state.parametricDieline = model;
    else applyParametricResizeRealTime(state.paramL, state.paramW, state.paramH);
    if (state.activeTab === 'details') renderDetailsTabUI();
  }

  function hasInteractiveRepairModal() {
    if (typeof HTMLDialogElement === 'undefined') return false;
    const dlg = document.getElementById('open-endpoints-dialog');
    return Boolean(dlg && dlg instanceof HTMLDialogElement && typeof dlg.showModal === 'function');
  }

  function promptOpenEndpointsRepair(report) {
    if (!report || !report.totalLoose || !hasInteractiveRepairModal()) {
      return Promise.resolve(false);
    }
    const dialog = document.getElementById('open-endpoints-dialog');
    const summary = document.getElementById('open-endpoints-summary');
    const btnKeep = document.getElementById('open-endpoints-keep');
    const btnRepair = document.getElementById('open-endpoints-repair');
    if (summary) {
      const parts = [];
      if (report.cutLoose > 0) parts.push(`${report.cutLoose} de corte`);
      if (report.foldLoose > 0) parts.push(`${report.foldLoose} de hendido`);
      const detail = parts.length ? ` (${parts.join(' y ')})` : '';
      let msg = `Se han detectado ${report.totalLoose} extremo${report.totalLoose === 1 ? '' : 's'} sin conectar${detail}.`;
      if (report.repairableCount > 0) {
        const actions = [];
        if (report.extendCount > 0) actions.push(`${report.extendCount} prolongación${report.extendCount === 1 ? '' : 'es'}`);
        if (report.trimCount > 0) actions.push(`${report.trimCount} recorte${report.trimCount === 1 ? '' : 's'}`);
        msg += ` Se pueden reparar ${report.repairableCount} (${actions.join(', ')}).`;
      }
      if (report.unchangedCount > 0) {
        msg += ` ${report.unchangedCount} sin cruce alcanzable quedará${report.unchangedCount === 1 ? '' : 'n'} donde está${report.unchangedCount === 1 ? '' : 'n'}.`;
      }
      msg += ' ¿Deseas proceder con la reparación antes de abrir el troquel?';
      summary.textContent = msg;
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        btnKeep.onclick = null;
        btnRepair.onclick = null;
        dialog.oncancel = null;
        if (dialog.open && typeof dialog.close === 'function') dialog.close();
        resolve(value);
      };
      btnKeep.onclick = () => done(false);
      btnRepair.onclick = () => done(true);
      dialog.oncancel = (ev) => { ev.preventDefault(); done(false); };
      dialog.showModal();
    });
  }

  function applyRepairedParsedSegments(parsed) {
    const repaired = DielineEngine.repairOpenEndpoints(parsed.cutSegmentsMm, parsed.foldSegmentsMm);
    return {
      ...parsed,
      cutSegmentsMm: repaired.cutSegments,
      foldSegmentsMm: repaired.foldSegments
    };
  }

  function loadSVGString(svgString, fileName, animateIntro = false) {
    try {
      const revision = ++modelRevision;
      state.svgText = svgString;
      state.activeFefcoEntry = null;
      state.activeModelDisplayName = '';
      state.isModelModified = false;
      updateHeaderActiveModelUI();
      const quickSel = document.getElementById('fefco-quick-select');
      if (quickSel) quickSel.value = '__SVG__';

      const parsed = DielineEngine.parseSVGDieline(svgString);
      const report = DielineEngine.inspectOpenEndpoints(parsed.cutSegmentsMm, parsed.foldSegmentsMm);

      const finish = (shouldRepair) => {
        if (revision !== modelRevision) return;
        try {
          const finalParsed = shouldRepair ? applyRepairedParsedSegments(parsed) : parsed;
          const model = DielineEngine.buildDielineModelFromParsed(finalParsed);
          state.boardCode = 'C1'; state.caliper = 1.5;
          applyNewDielineModel(model, fileName || 'troquel.svg', animateIntro, true);
          if (shouldRepair) {
            state.isModelModified = true;
            updateHeaderActiveModelUI();
          }
        } catch (err) {
          console.error('Error procesando el archivo SVG:', err);
          alert('Error al procesar el archivo SVG: ' + err.message);
        }
      };

      if (report.totalLoose > 0 && hasInteractiveRepairModal()) {
        promptOpenEndpointsRepair(report).then(finish);
      } else {
        finish(false);
      }
    } catch (err) {
      console.error('Error procesando el archivo SVG:', err);
      alert('Error al procesar el archivo SVG: ' + err.message);
    }
  }

  const shardLoadPromises = new Map();

  function loadPacdoraShard(shardKey) {
    if (!shardKey) return Promise.resolve([]);
    window.PACDORA_CATALOG_SHARDS = window.PACDORA_CATALOG_SHARDS || {};
    if (window.PACDORA_CATALOG_SHARDS[shardKey]) {
      return Promise.resolve(window.PACDORA_CATALOG_SHARDS[shardKey]);
    }
    if (shardLoadPromises.has(shardKey)) {
      return shardLoadPromises.get(shardKey);
    }

    const indexObj = window.PACDORA_CATALOG_INDEX;
    const scriptUrl = (indexObj && indexObj.shards && indexObj.shards[shardKey])
      ? indexObj.shards[shardKey]
      : `assets/pacdora-catalog/${shardKey}.js`;

    const p = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = scriptUrl;
      s.async = true;
      s.onload = () => {
        resolve(window.PACDORA_CATALOG_SHARDS[shardKey] || []);
      };
      s.onerror = () => {
        console.warn('No se pudo cargar el módulo de categoría:', scriptUrl);
        resolve([]);
      };
      document.head.appendChild(s);
    });

    shardLoadPromises.set(shardKey, p);
    return p;
  }

  async function resolveFullPacdoraModel(metaEntry) {
    if (!metaEntry) return null;
    if (metaEntry.knifeData && metaEntry.knifeData.faces) return metaEntry;

    // Si pertenece a los 116 modelos FEFCO precargados en memoria
    if (window.FEFCO_CATALOG) {
      const fMatch = window.FEFCO_CATALOG.find(x => Number(x.num) === Number(metaEntry.num));
      if (fMatch && fMatch.knifeData) return fMatch;
    }

    if (metaEntry.shard) {
      const list = await loadPacdoraShard(metaEntry.shard);
      const found = list.find(x => Number(x.num) === Number(metaEntry.num) || Number(x.id) === Number(metaEntry.id));
      if (found && found.knifeData) return found;
    }
    return null;
  }

  async function loadFefcoModel(fefcoEntry, animateIntro = true) {
    if (!fefcoEntry) return;
    const revision = ++modelRevision;
    try {
      if(fefcoEntry.userModel || fefcoEntry.bundledModel){
        if (fefcoEntry.userModel) UserLibrary.validate(fefcoEntry);
        state.activeFefcoEntry=fefcoEntry;
        state.svgText=fefcoEntry.svgText || '';
        state.boardCode=fefcoEntry.boardCode;
        state.caliper=UserLibrary.boardThicknessMm[fefcoEntry.boardCode]||1.5;
        let model = JSON.parse(JSON.stringify(fefcoEntry.geometry));
        let repaired = false;
        const report = DielineEngine.inspectOpenEndpoints(model.cutSegments, model.foldSegments);
        if (report.totalLoose > 0 && hasInteractiveRepairModal()) {
          const shouldRepair = await promptOpenEndpointsRepair(report);
          if (revision !== modelRevision) return;
          if (shouldRepair) {
            model = DielineEngine.repairDielineModel(model).model;
            repaired = true;
          }
        }
        applyNewDielineModel(model, fefcoEntry.name, animateIntro, repaired);
        if (repaired) {
          state.isModelModified = true;
          updateHeaderActiveModelUI();
        }
        return;
      }
      const fullEntry = await resolveFullPacdoraModel(fefcoEntry);
      if (revision !== modelRevision) return;
      if (!fullEntry || !fullEntry.knifeData) {
        alert('No se encontró la geometría vectorial del modelo #' + fefcoEntry.num);
        return;
      }

      state.activeFefcoEntry = fullEntry;
      state.boardCode='C1';state.caliper=1.5;
      const quickSel = document.getElementById('fefco-quick-select');
      if (quickSel) {
        // Asegurar que la opción exista en el desplegable rápido
        let opt = Array.from(quickSel.options).find(o => o.value === String(fullEntry.num));
        if (!opt) {
          opt = document.createElement('option');
          opt.value = String(fullEntry.num);
          const prefix = fullEntry.fefcoCode ? `${fullEntry.fefcoCode} (#${fullEntry.num})` : `#${fullEntry.num}`;
          opt.textContent = `${prefix} — ${nombreModelo(fullEntry)} (${fullEntry.length}×${fullEntry.width}×${fullEntry.height} mm)`;
          quickSel.appendChild(opt);
        }
        quickSel.value = String(fullEntry.num);
      }

      let model = DielineEngine.buildDielineModelFromPacdora(fullEntry.knifeData, fullEntry);
      let repaired = false;
      const report = DielineEngine.inspectOpenEndpoints(model.cutSegments, model.foldSegments);
      if (report.totalLoose > 0 && hasInteractiveRepairModal()) {
        const shouldRepair = await promptOpenEndpointsRepair(report);
        if (revision !== modelRevision) return;
        if (shouldRepair) {
          model = DielineEngine.repairDielineModel(model).model;
          repaired = true;
        }
      }
      const codePrefix = fullEntry.fefcoCode ? `${fullEntry.fefcoCode} (#${fullEntry.num})` : `#${fullEntry.num}`;
      const title = `${codePrefix} · ${nombreModelo(fullEntry)}`;
      applyNewDielineModel(model, title, animateIntro, repaired);
      if (repaired) {
        state.isModelModified = true;
        updateHeaderActiveModelUI();
      }
    } catch (err) {
      console.error('Error cargando modelo del catálogo:', err);
      alert('Error al construir el modelo: ' + err.message);
    }
  }

  /**
   * Redimensiona en tiempo real el modelo actual (tanto .SVG como los 116 modelos FEFCO)
   * al alterar Largo (L), Ancho (W) o Alto (H) en la vista 2D, actualizando al instante el 2D y el 3D.
   */
  function persistDimensionAnchors() {
    if (!state.dieline) return;
    // The reference dimensions describe existing geometry, not the newly
    // assigned measurement. Replacing them loses the delta for related walls.
    state.dieline.boxDimensionsMm ||= {length: state.paramL, width: state.paramW, depth: state.paramH};
    state.baseDieline = vectorClone(state.dieline);
    state.parametricDieline = state.dieline;
    // Current geometry already includes local band edits.
    state.openParamsValues = {};
  }

  function applyParametricResizeRealTime(newL, newW, newH) {
    if (!state.baseDieline) return;
    if(state.dieline?.vector3DStale){document.getElementById('param-sync-status').textContent='Cierra el contorno antes de cambiar las medidas.';return;}
    const incoming = [newL,newW,newH].map((v,i) => Math.max(1, Math.min(2000, Number(v) || [state.paramL,state.paramW,state.paramH][i])));
    if (state.dieline && incoming.some((v,i) => v !== [state.paramL,state.paramW,state.paramH][i])) recordUndoState();
    state.paramL = Math.max(1, Math.min(2000, Number(newL) || state.paramL));
    state.paramW = Math.max(1, Math.min(2000, Number(newW) || state.paramW));
    state.paramH = Math.max(1, Math.min(2000, Number(newH) || state.paramH));
    const board = resolveMaterialFinish(state.boardId);
    const ratio = state.caliper / (board?.caliper || state.caliper);
    const inside = (board?.insideLoss || 0) * ratio;
    const outside = (board?.outsideGain || 0) * ratio;
    const mfg = [state.paramL, state.paramW, state.paramH];
    let resized = DielineEngine.resizeDielineParametric(state.baseDieline, ...mfg);
    if (!resized) return;
    for (const [key, targetSpan] of Object.entries(state.openParamsValues)) {
      const match = /^band:(\d+):(x|y)$/.exec(key);
      if (!match || !Number.isFinite(Number(targetSpan))) continue;
      const face = resized.faces.find(f => String(f.id) === match[1]);
      if (!face) continue;
      const axis = match[2]; const min = axis === 'x' ? face.bounds.minX : face.bounds.minY;
      const max = axis === 'x' ? face.bounds.maxX : face.bounds.maxY;
      if (max - min <= 1 || Number(targetSpan) <= 1) continue;
      resized = DielineEngine.resizeDielineParametric(resized, ...mfg, {axis, min, max, targetSpan: Number(targetSpan)});
    }
    const dims = values => ({L: +values[0].toFixed(2), W: +values[1].toFixed(2), H: +values[2].toFixed(2)});
    // Offsets are material-based estimates, not the original model's manufacturing rules.
    resized = {...resized, solverDimensions: {mfg: dims(mfg), inner: dims(mfg.map(v => Math.max(0, v - inside))), outer: dims(mfg.map(v => v + outside))}};
    state.parametricDieline = resized;
    state.dieline = rebuildModelWithParts(resized, true);
    state.solverAvailable = true;
    state.solverPending = false;
    document.getElementById('param-sync-status').textContent = resized.dimensionErrors?.length
      ? 'Hay medidas sin resolver: las cotas muestran la geometría real.'
      : 'Cálculo local · medidas estimadas';
    updateDielineInfoUI(state.dieline);
    if (typeof updateB1RetranqueosUI === 'function') updateB1RetranqueosUI(state.dieline);
    rebuild3DMesh();
    setMasterFold(state.masterFold);
    fitCameraToModel(true, true);
  }

  // ============================================================================
  // MOTOR DE SUBDIVISIÓN DE MALLA PARA HENDIDOS CHAFADOS (POR AMBAS CARAS)
  // ============================================================================

  /**
   * Recorta un polígono 2D contra un semiplano definido por un punto `linePt` y vector normal `normal`.
   */
  function clipPolygonHalfPlane(poly, linePt, normal, keepGreaterEqual) {
    if (!poly || poly.length < 3) return [];
    const out = [];
    const eps = 1e-6;
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i];
      const prev = poly[(i + poly.length - 1) % poly.length];
      const dCur = (cur.x - linePt.x) * normal.x + (cur.y - linePt.y) * normal.y;
      const dPrev = (prev.x - linePt.x) * normal.x + (prev.y - linePt.y) * normal.y;
      const curIn = keepGreaterEqual ? dCur >= -eps : dCur <= eps;
      const prevIn = keepGreaterEqual ? dPrev >= -eps : dPrev <= eps;

      if (curIn !== prevIn) {
        const denom = dPrev - dCur;
        const t = Math.abs(denom) > 1e-12 ? dPrev / denom : 0.5;
        out.push({
          x: prev.x + t * (cur.x - prev.x),
          y: prev.y + t * (cur.y - prev.y)
        });
      }
      if (curIn) {
        out.push(cur);
      }
    }
    return out;
  }

  /**
   * Evalúa el factor de aplastamiento / chafado en cualquier punto 2D (x, y) del panel
   * respecto a todas las líneas rojas de doblez conectadas a esta cara.
   * Devuelve:
   *  - scaleZ: factor de espesor en [1 - crushDepth, 1.0] (se aplica a +t/2 y -t/2 para hundir AMBAS caras)
   *  - gradX, gradY: derivadas espaciales para inclinar las normales 3D hacia el surco del hendido
   *  - shade: factor de oscurecimiento suave en el fondo del canal por compresión de fibras
   */
  function evaluateCreaseCrushField(x, y, faceHingeData, creaseW, crushDepth) {
    if (crushDepth <= 0.001 || creaseW <= 0.05 || faceHingeData.length === 0) {
      return { scaleZ: 1.0, gradX: 0, gradY: 0, shade: 1.0 };
    }

    let minScaleZ = 1.0;
    let totalGradX = 0;
    let totalGradY = 0;

    for (let i = 0; i < faceHingeData.length; i++) {
      const hd = faceHingeData[i];
      // Distancia perpendicular hacia el interior del panel desde la línea roja
      const dPerp = (x - hd.p1.x) * hd.nx + (y - hd.p1.y) * hd.ny;
      if (dPerp < -0.25 || dPerp >= creaseW) continue;

      // Verificar proyección longitudinal a lo largo del segmento de la línea roja
      const along = (x - hd.p1.x) * hd.tx + (y - hd.p1.y) * hd.ty;
      if (along < -creaseW || along > hd.len + creaseW) continue;

      const dClamped = Math.max(0, dPerp);
      const s = Math.min(1, dClamped / creaseW); // s = 0 en la línea roja, s = 1 fuera del canal

      // Perfil de chafado de troquel (curva suave con garganta marcada en s=0):
      // s=0 -> scale = 1 - crushDepth; s=1 -> scale = 1.0, derivada 0 en ambos extremos
      const smooth = s * s * (3 - 2 * s);
      const scale = (1.0 - crushDepth) + crushDepth * smooth;

      // Derivada d(scale)/d(dPerp) = crushDepth * 6 * s * (1 - s) / creaseW
      const dScale_dPerp = (crushDepth * 6 * s * (1 - s)) / creaseW;

      if (scale < minScaleZ) {
        minScaleZ = scale;
      }
      totalGradX += dScale_dPerp * hd.nx;
      totalGradY += dScale_dPerp * hd.ny;
    }

    const compression = (1.0 - minScaleZ) / Math.max(0.01, crushDepth);
    // Sombrear sutilmente el fondo del surco chafado (simula oclusión ambiental y fibra prensada)
    const shade = 1.0 - 0.28 * compression;

    return {
      scaleZ: minScaleZ,
      gradX: totalGradX,
      gradY: totalGradY,
      shade
    };
  }

  /**
   * Construye la geometría 3D de un panel subdividiendo su malla en franjas paralelas
   * a cada línea roja de doblez para crear el efecto real de HENDIDO CHAFADO / HUNDIDO
   * por AMBAS caras (interior +Z y exterior -Z), manteniendo el plano medio en z = 0.
   */
  function createCrushedPanelGeometry(face, faceHinges, caliper, globalBounds) {
    const crushDepth = state.crushDepthRatio;
    const creaseW = Math.max(0.8, caliper * state.creaseWidthFactor);

    // Precalcular vectores unitarios (tangente y normal hacia adentro del panel) de cada línea roja
    const faceHingeData = faceHinges.map(h => {
      const dx = h.p2.x - h.p1.x;
      const dy = h.p2.y - h.p1.y;
      const len = Math.hypot(dx, dy) || 1;
      const tx = dx / len;
      const ty = dy / len;
      let nx = -ty;
      let ny = tx;
      const toCentX = face.centroid.x - h.p1.x;
      const toCentY = face.centroid.y - h.p1.y;
      if (nx * toCentX + ny * toCentY < 0) {
        nx = -nx;
        ny = -ny;
      }
      return { h, p1: h.p1, p2: h.p2, len, tx, ty, nx, ny };
    });

    // 1. Subdividir el polígono del panel en franjas paralelas a cada línea roja (6 escalones por hendido)
    // Triangulate the actual contour and holes before clipping crease bands.
    // Starting with triangles also handles concave notches without filling them in.
    const contour = face.polygon.map(p => new THREE.Vector2(p.x, p.y));
    const holes = (face.holes || []).map(ring => ring.map(p => new THREE.Vector2(p.x, p.y)));
    const triangles = THREE.ShapeUtils.triangulateShape(contour, holes);
    const points = contour.concat(...holes);
    let subPolys = triangles.map(indices => {
      const ring = indices.map(i => ({x: points[i].x, y: points[i].y}));
      const [a,b,c] = ring;
      if ((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x) < 0) ring.reverse();
      return ring;
    });
    const stepRatios = [0.14, 0.28, 0.45, 0.64, 0.82, 1.0];

    for (const hd of faceHingeData) {
      for (const ratio of stepRatios) {
        const dist = creaseW * ratio;
        const linePt = { x: hd.p1.x + hd.nx * dist, y: hd.p1.y + hd.ny * dist };
        const nextList = [];
        for (let i = 0; i < subPolys.length; i++) {
          const poly = subPolys[i];
          const pNear = clipPolygonHalfPlane(poly, linePt, { x: hd.nx, y: hd.ny }, false);
          const pFar = clipPolygonHalfPlane(poly, linePt, { x: hd.nx, y: hd.ny }, true);
          if (pNear.length >= 3) nextList.push(pNear);
          if (pFar.length >= 3) nextList.push(pFar);
        }
        subPolys = nextList;
      }
    }

    // Buffers para los 3 grupos de materiales:
    // Grupo 0: Cara Exterior (z < 0)
    // Grupo 1: Cara Interior (z > 0)
    // Grupo 2: Canto Corrugado / Borde Cortado
    const groupData = [
      { pos: [], norm: [], uv: [], col: [] }, // 0: Exterior
      { pos: [], norm: [], uv: [], col: [] }, // 1: Interior
      { pos: [], norm: [], uv: [], col: [] }  // 2: Canto
    ];

    const minX3d = globalBounds.minX;
    const maxX3d = globalBounds.maxX;
    const minY3d = -globalBounds.maxY;
    const maxY3d = -globalBounds.minY;
    const spanX = Math.max(1, maxX3d - minX3d);
    const spanY = Math.max(1, maxY3d - minY3d);
    const grainScaleMM = 130.0;
    // corrugado.png is 295 x 37 px: preserve its aspect ratio across full thickness.
    // One image contains several waves; this is a visual pitch, not a board specification.
    const fluteWaveSpanMM = Math.max(0.01, caliper) * (295 / 37);
    const halfT = caliper * 0.5;

    function pushVertex(grpIdx, vx, vy, vz, nx, ny, nz, u, v, shade) {
      const g = groupData[grpIdx];
      g.pos.push(vx, vy, vz);
      g.norm.push(nx, ny, nz);
      g.uv.push(u, v);
      g.col.push(shade, shade, shade);
    }

    function evalPoint3D(pt2d) {
      const x = pt2d.x;
      const y = pt2d.y;
      const x3d = x;
      const y3d = -y;
      const crush = evaluateCreaseCrushField(x, y, faceHingeData, creaseW, crushDepth);

      // Exterior (+Z) coincide con la cara impresa visible en el plano 2D (sin espejar)
      // Interior (-Z) es la cara interna hacia la que pliegan las paredes
      const zOuter = +halfT * crush.scaleZ;
      const zInner = -halfT * crush.scaleZ;

      // Como x3d = x, y3d = -y:
      // dzOuter/dx3d = +halfT * gradX ; dzOuter/dy3d = -halfT * gradY
      const dzOdx = halfT * crush.gradX;
      const dzOdy = -halfT * crush.gradY;

      // Normal unitaria de la cara exterior (+Z) inclinada hacia el canal chafado
      const lenO = Math.hypot(dzOdx, dzOdy, 1.0);
      const nOx = -dzOdx / lenO;
      const nOy = -dzOdy / lenO;
      const nOz = 1.0 / lenO;

      // Normal unitaria de la cara interior (-Z) inclinada simétricamente hacia el canal chafado
      const nIx = -dzOdx / lenO;
      const nIy = -dzOdy / lenO;
      const nIz = -1.0 / lenO;

      // UVs Cara Exterior e Interior
      let uOut, vOut;
      if (state.customArtworkTex) {
        uOut = (x3d - minX3d) / spanX;
        vOut = state.customArtworkFlipY ? 1.0 - (y3d - minY3d) / spanY : (y3d - minY3d) / spanY;
      } else {
        uOut = x3d / grainScaleMM;
        vOut = y3d / grainScaleMM;
      }
      const uIn = x3d / grainScaleMM;
      const vIn = y3d / grainScaleMM;

      return {
        x3d, y3d,
        zInner, zOuter,
        nIx, nIy, nIz,
        nOx, nOy, nOz,
        uOut, vOut,
        uIn, vIn,
        shade: crush.shade
      };
    }

    // 2. Generar triángulos de la Cara Exterior (Grupo 0) y Cara Interior (Grupo 1)
    for (let pIdx = 0; pIdx < subPolys.length; pIdx++) {
      const poly = subPolys[pIdx];
      if (poly.length < 3) continue;

      // Pre-evaluar vértices del sub-polígono
      const vList = poly.map(evalPoint3D);

      // Al transformar de 2D SVG (CW, área > 0) a 3D (x3d = x, y3d = -y), el polígono queda en sentido horario (CW) visto desde +Z.
      // Por tanto, para que la orientación de caras (Face Orientation / Front-Face CCW) sea 100% exterior:
      // - Cara Exterior (Grupo 0, normal hacia +Z, cara impresa 2D): orden (v0, v2, v1) -> producto vectorial hacia +Z.
      // - Cara Interior (Grupo 1, normal hacia -Z): orden (v0, v1, v2) -> producto vectorial hacia -Z.
      const v0 = vList[0];
      for (let i = 1; i < vList.length - 1; i++) {
        const v1 = vList[i];
        const v2 = vList[i + 1];

        // Cara Exterior (Grupo 0, mira hacia +Z, orientación CCW vista desde fuera)
        pushVertex(0, v0.x3d, v0.y3d, v0.zOuter, v0.nOx, v0.nOy, v0.nOz, v0.uOut, v0.vOut, v0.shade);
        pushVertex(0, v2.x3d, v2.y3d, v2.zOuter, v2.nOx, v2.nOy, v2.nOz, v2.uOut, v2.vOut, v2.shade);
        pushVertex(0, v1.x3d, v1.y3d, v1.zOuter, v1.nOx, v1.nOy, v1.nOz, v1.uOut, v1.vOut, v1.shade);

        // Cara Interior (Grupo 1, mira hacia -Z, orientación CCW vista desde dentro)
        pushVertex(1, v0.x3d, v0.y3d, v0.zInner, v0.nIx, v0.nIy, v0.nIz, v0.uIn, v0.vIn, v0.shade);
        pushVertex(1, v1.x3d, v1.y3d, v1.zInner, v1.nIx, v1.nIy, v1.nIz, v1.uIn, v1.vIn, v1.shade);
        pushVertex(1, v2.x3d, v2.y3d, v2.zInner, v2.nIx, v2.nIy, v2.nIz, v2.uIn, v2.vIn, v2.shade);
      }
    }

    // 3. Generar el Canto Perimetral (Grupo 2: Flauta Corrugada en bordes azules y cierre biselado en líneas rojas)
    // Subdividimos los segmentos del perímetro cuando están cerca de un hendido para que el canto acompañe la curva chafada
    for (const [ringIndex, sourceRing] of [face.polygon, ...(face.holes || [])].entries()) {
    const signedArea = sourceRing.reduce((sum,p,i) => {const q=sourceRing[(i+1)%sourceRing.length]; return sum+p.x*q.y-q.x*p.y;},0);
    const ring = (signedArea > 0) === (ringIndex === 0) ? sourceRing : sourceRing.slice().reverse();

    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen < 1e-4) continue;

      // Comprobar si este tramo del perímetro está cerca de algún hendido para subdividirlo finamente
      let minDistToHinge = Infinity;
      for (const hd of faceHingeData) {
        const dA = Math.abs((a.x - hd.p1.x) * hd.nx + (a.y - hd.p1.y) * hd.ny);
        const dB = Math.abs((b.x - hd.p1.x) * hd.nx + (b.y - hd.p1.y) * hd.ny);
        minDistToHinge = Math.min(minDistToHinge, dA, dB);
      }

      const numSub = minDistToHinge <= creaseW * 1.2
        ? Math.max(1, Math.min(18, Math.ceil(segLen / (creaseW * 0.16))))
        : 1;

      // Normal 3D unitaria apuntando hacia AFUERA del perímetro en el plano XY
      // (Dado que el anillo en 3D (x, -y) es CW, el exterior está a la izquierda: (-dy3d, +dx3d))
      const dx3d = b.x - a.x;
      const dy3d = (-b.y) - (-a.y);
      const len3d = Math.hypot(dx3d, dy3d) || 1;
      const enX = -dy3d / len3d;
      const enY = dx3d / len3d;

      for (let k = 0; k < numSub; k++) {
        const t0 = k / numSub;
        const t1 = (k + 1) / numSub;
        const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
        const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };

        const e0 = evalPoint3D(p0);
        const e1 = evalPoint3D(p1);

        // Global material coordinates keep phase continuous across panels and holes.
        // Along Y, U stays constant: longitudinal cuts cannot show repeated waves.
        const u0 = (p0.x - globalBounds.minX) / fluteWaveSpanMM;
        const u1 = (p1.x - globalBounds.minX) / fluteWaveSpanMM;
        const vBot = 0;
        const vTop = 1;

        // Dos triángulos con orientación CCW vista desde fuera del canto (normal = enX, enY, 0)
        // Como ahora zInner (-Z) < zOuter (+Z), avanzamos de zInner a zOuter para conservar la normal exterior
        pushVertex(2, e0.x3d, e0.y3d, e0.zInner, enX, enY, 0, u0, vBot, e0.shade);
        pushVertex(2, e0.x3d, e0.y3d, e0.zOuter, enX, enY, 0, u0, vTop, e0.shade);
        pushVertex(2, e1.x3d, e1.y3d, e1.zOuter, enX, enY, 0, u1, vTop, e1.shade);

        pushVertex(2, e0.x3d, e0.y3d, e0.zInner, enX, enY, 0, u0, vBot, e0.shade);
        pushVertex(2, e1.x3d, e1.y3d, e1.zOuter, enX, enY, 0, u1, vTop, e1.shade);
        pushVertex(2, e1.x3d, e1.y3d, e1.zInner, enX, enY, 0, u1, vBot, e1.shade);
      }

    }
    }

    // 4. Ensamblar el THREE.BufferGeometry final con sus 3 grupos de materiales
    const allPos = [];
    const allNorm = [];
    const allUv = [];
    const allCol = [];
    const geo = new THREE.BufferGeometry();

    let vertexCursor = 0;
    for (let gIdx = 0; gIdx < 3; gIdx++) {
      const g = groupData[gIdx];
      const count = g.pos.length / 3;
      if (count > 0) {
        for (let i = 0; i < g.pos.length; i++) {
          allPos.push(g.pos[i]);
          allNorm.push(g.norm[i]);
          allCol.push(g.col[i]);
        }
        for (let i = 0; i < g.uv.length; i++) {
          allUv.push(g.uv[i]);
        }
        geo.addGroup(vertexCursor, count, gIdx);
        vertexCursor += count;
      }
    }

    geo.setAttribute('position', new THREE.Float32BufferAttribute(allPos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(allNorm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(allUv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(allCol, 3));
    // GLTFExporter slices material groups through the index accessor. Without
    // indices this bundled version exports the whole mesh once per material.
    geo.setIndex(Array.from({length: vertexCursor}, (_, i) => i));

    return geo;
  }

  /**
   * Construye toda la jerarquía cinemática 3D del troquel:
   * - Cada panel tiene sus hendidos chafados por ambas caras.
   * - Cada eje de rotación (pivotGroup) está exactamente en z = 0 (el centro del espesor del cartón).
   */
  function rebuild3DMesh() {
    if (!state.dieline || !rootBoxGroup) return;

    while (rootBoxGroup.children.length > 0) {
      const child = rootBoxGroup.children[0];
      rootBoxGroup.remove(child);
      const materials = new Set();
      child.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) if (material) materials.add(material);
      });
      for (const material of materials) material.dispose();
    }
    pivotMap.clear();
    faceMeshMap.clear();

    const model = state.dieline;
    const caliper = state.caliper;
    const materials = buildBoardMaterials();

    dielineRootGroup = new THREE.Group();
    dielineRootGroup.name = 'Troquel_Raiz_1_1_mm';
    rootBoxGroup.add(dielineRootGroup);

    const faceById = new Map();
    for (const f of model.faces) faceById.set(f.id, f);

    const childrenHingesByFace = new Map();
    const allHingesByFace = new Map();
    for (const f of model.faces) {
      childrenHingesByFace.set(f.id, []);
      allHingesByFace.set(f.id, []);
    }
    for (const h of model.hinges) {
      if (childrenHingesByFace.has(h.parentFaceId)) {
        childrenHingesByFace.get(h.parentFaceId).push(h);
      }
      if (allHingesByFace.has(h.parentFaceId)) {
        allHingesByFace.get(h.parentFaceId).push(h);
      }
      if (allHingesByFace.has(h.childFaceId)) {
        allHingesByFace.get(h.childFaceId).push(h);
      }
    }

    const cutLineMat = new THREE.LineBasicMaterial({
      color: 0x009ee3,
      transparent: true,
      opacity: 0.82
    });
    const creaseLineMat = new THREE.LineBasicMaterial({
      color: 0xe5007d,
      transparent: true,
      opacity: 0.90
    });

    // Radio del núcleo central comprimido en la línea roja (en z = 0)
    const pinchedThickness = caliper * Math.max(0.15, 1.0 - state.crushDepthRatio);
    const coreRadius = pinchedThickness * 0.48;

    const builtFaces = new Set();
    function buildFaceNode(faceId, parentContainer, originOffset3D) {
      const face = faceById.get(faceId);
      if (!face || builtFaces.has(faceId)) return;
      builtFaces.add(faceId);

      const safeFaceName = (face.label || `Panel_${face.id}`).replace(/[^a-zA-Z0-9_]/g, '_');
      const faceHolder = new THREE.Group();
      faceHolder.name = `FaceHolder_${face.id}_${safeFaceName}`;
      parentContainer.add(faceHolder);

      // Generar la malla 3D con los canales de hendido chafados por ambas caras (excluyendo puentes sintéticos sin hendido)
      const faceHinges = (allHingesByFace.get(faceId) || []).filter(h => !h.isOrphanBridge);
      const geo = createCrushedPanelGeometry(face, faceHinges, caliper, model.bounds);
      // Trasladar respecto al pivote padre (que está en z = 0, centro exacto del espesor)
      geo.translate(-originOffset3D.x, -originOffset3D.y, -originOffset3D.z);

      const mesh = new THREE.Mesh(geo, materials);
      mesh.name = `Mesh_${face.id}_${safeFaceName}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { faceId: face.id, face };
      faceHolder.add(mesh);

      // Contorno azul técnico de corte (no se incluye al exportar a GLB para que Blender reciba solo la geometría física limpia)
      const loopPtsOuter = [];
      const loopPtsInner = [];
      for (let i = 0; i <= face.polygon.length; i++) {
        const pt = face.polygon[i % face.polygon.length];
        const lx = pt.x - originOffset3D.x;
        const ly = -pt.y - originOffset3D.y;
        const crush = evaluateCreaseCrushField(
          pt.x,
          pt.y,
          faceHinges.map(h => {
            const dx = h.p2.x - h.p1.x, dy = h.p2.y - h.p1.y, len = Math.hypot(dx, dy) || 1;
            let nx = -dy / len, ny = dx / len;
            if (nx * (face.centroid.x - h.p1.x) + ny * (face.centroid.y - h.p1.y) < 0) { nx = -nx; ny = -ny; }
            return { p1: h.p1, p2: h.p2, len, tx: dx / len, ty: dy / len, nx, ny };
          }),
          Math.max(0.8, caliper * state.creaseWidthFactor),
          state.crushDepthRatio
        );
        const zOff = (caliper * 0.5) * crush.scaleZ + 0.06;
        loopPtsOuter.push(new THREE.Vector3(lx, ly, -zOff));
        loopPtsInner.push(new THREE.Vector3(lx, ly, +zOff));
      }
      const cutOutline = new THREE.Group();
      cutOutline.name = `CAD_Helper_Cut_${face.id}`;
      cutOutline.userData.isCADHelper = true;
      cutOutline.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(loopPtsOuter), cutLineMat));
      cutOutline.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(loopPtsInner), cutLineMat));
      cutOutline.visible = state.showCutLines3D;
      faceHolder.add(cutOutline);

      const childHinges = childrenHingesByFace.get(faceId) || [];
      const creaseLinesGroup = new THREE.Group();
      creaseLinesGroup.name = `CAD_Helper_Crease_${face.id}`;
      creaseLinesGroup.userData.isCADHelper = true;
      creaseLinesGroup.visible = state.showCreaseLines3D;
      faceHolder.add(creaseLinesGroup);

      for (const hinge of childHinges) {
        // Eje de la bisagra exactamente en z = 0 (el centro geométrico del espesor del cartón)
        const p1_3d = new THREE.Vector3(hinge.p1.x, -hinge.p1.y, 0);
        const p2_3d = new THREE.Vector3(hinge.p2.x, -hinge.p2.y, 0);

        const segVec = new THREE.Vector3().subVectors(p2_3d, p1_3d);
        const segLen = segVec.length();
        const axis3d = segVec.clone().normalize();

        if (!hinge.isOrphanBridge) {
          const cPts = [
            new THREE.Vector3(p1_3d.x - originOffset3D.x, p1_3d.y - originOffset3D.y, -coreRadius - 0.1),
            new THREE.Vector3(p2_3d.x - originOffset3D.x, p2_3d.y - originOffset3D.y, -coreRadius - 0.1),
            new THREE.Vector3(p1_3d.x - originOffset3D.x, p1_3d.y - originOffset3D.y, +coreRadius + 0.1),
            new THREE.Vector3(p2_3d.x - originOffset3D.x, p2_3d.y - originOffset3D.y, +coreRadius + 0.1)
          ];
          creaseLinesGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(cPts), creaseLineMat));

          // Cilindro de fibra comprimida exactamente en el eje central z = 0 del hendido chafado
          if (segLen > 1 && coreRadius > 0.08) {
            const knuckleGeo = new THREE.CylinderGeometry(coreRadius, coreRadius, segLen, 16, 1, false);
            const knuckleMesh = new THREE.Mesh(knuckleGeo, matCreaseCore);
            knuckleMesh.name = `Hendido_Nucleo_${hinge.id}`;
            knuckleMesh.castShadow = true;
            knuckleMesh.receiveShadow = true;

            const midPt = new THREE.Vector3().addVectors(p1_3d, p2_3d).multiplyScalar(0.5).sub(originOffset3D);
            knuckleMesh.position.copy(midPt);
            knuckleMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis3d);
            faceHolder.add(knuckleMesh);
          }
        }

        const p1Local = new THREE.Vector3(p1_3d.x - originOffset3D.x, p1_3d.y - originOffset3D.y, 0);
        const p2Local = new THREE.Vector3(p2_3d.x - originOffset3D.x, p2_3d.y - originOffset3D.y, 0);

        // Resaltado 3D para hendidos seleccionados en 'Control de Hendidos'
        const selHingePts = [
          new THREE.Vector3(p1Local.x, p1Local.y, -coreRadius - 0.35),
          new THREE.Vector3(p2Local.x, p2Local.y, -coreRadius - 0.35),
          new THREE.Vector3(p1Local.x, p1Local.y, +coreRadius + 0.35),
          new THREE.Vector3(p2Local.x, p2Local.y, +coreRadius + 0.35)
        ];
        const selHingeMat = new THREE.LineBasicMaterial({
          color: 0x0ea5e9,
          depthTest: false,
          transparent: true,
          opacity: 0.95
        });
        const hingeHighlightMesh = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(selHingePts), selHingeMat);
        hingeHighlightMesh.name = `CAD_Helper_SelHinge_${hinge.id}`;
        hingeHighlightMesh.userData.isCADHelper = true;
        hingeHighlightMesh.renderOrder = 25;
        hingeHighlightMesh.visible = state.selectedHinges?.has(hinge.id) || false;
        faceHolder.add(hingeHighlightMesh);

        // Grupo pivote anclado en p1_3d con z = 0 (centro exacto del espesor)
        const pivotGroup = new THREE.Group();
        pivotGroup.name = `Pivot_${hinge.id}`;
        pivotGroup.position.set(
          p1_3d.x - originOffset3D.x,
          p1_3d.y - originOffset3D.y,
          0
        );
        faceHolder.add(pivotGroup);

        const childFace = faceById.get(hinge.childFaceId);

        pivotMap.set(hinge.id, {
          pivotGroup,
          axis3d,
          basePos: new THREE.Vector3(
            p1_3d.x - originOffset3D.x,
            p1_3d.y - originOffset3D.y,
            0
          ),
          p1Local,
          p2Local,
          faceHolder,
          hingeHighlightMesh,
          hinge,
          childFace,
          parentFace: face
        });

        buildFaceNode(hinge.childFaceId, pivotGroup, p1_3d);
      }

      faceMeshMap.set(face.id, {
        mesh,
        cutOutline,
        creaseLines: creaseLinesGroup,
        face
      });
    }

    const rootFace = faceById.get(model.rootFaceId);
    const rootOrigin3D = new THREE.Vector3(
      rootFace ? rootFace.centroid.x : 0,
      rootFace ? -rootFace.centroid.y : 0,
      0
    );

    buildFaceNode(model.rootFaceId, dielineRootGroup, rootOrigin3D);
    for (const face of model.faces) if (!builtFaces.has(face.id)) buildFaceNode(face.id, dielineRootGroup, rootOrigin3D);

    applyFoldAngles();
    updateSelectionHighlight();
    mark3DDirty();
  }

  /**
   * Calcula el ángulo objetivo (en grados) de una bisagra para un valor maestro t en [0, 1].
   * Cada área móvil termina a 90° respecto a su padre, sin sobreplegado.
   */
  function computeHingeAngleAtProgress(hinge, childFace, progressT, sequenceMode) {
    if (hinge.isOrphanBridge) return 0;
    const hasCustomAngle = state.customHingeTargetAngles && state.customHingeTargetAngles[hinge.id] !== undefined;
    if (!hasCustomAngle && hinge.defaultAngle === 0) return 0;
    const customTargetDeg = hasCustomAngle ? Number(state.customHingeTargetAngles[hinge.id]) : null;

    // Orden de plegado personalizado por pasos (1, 2, 3...) o reseteado por el usuario
    const hasCustomOrder = state.foldOrderSteps > 0 || state.customFoldOrderCleared;
    if (sequenceMode === 'phased' && hasCustomOrder) {
      if (!childFace || !state.customFoldOrder || !state.customFoldOrder[childFace.id]) {
        return 0;
      }
      const totalSteps = Math.max(1, state.foldOrderSteps);
      const step = state.customFoldOrder[childFace.id];
      const start = (step - 1) / totalSteps;
      const end = step / totalSteps;
      const t = Math.max(0, Math.min(1, (progressT - start) / Math.max(1e-5, end - start)));
      const targetDeg = hasCustomAngle ? customTargetDeg : ((Math.sign(hinge.defaultAngle) || 1) * 90);
      return +(targetDeg * t * t * (3 - 2 * t)).toFixed(2);
    }

    // Preserve catalog timing and fold direction, respecting custom target angle if set.
    if (sequenceMode === 'phased' && hinge.animSteps && hinge.animSteps.length > 0) {
      const start = Math.min(...hinge.animSteps.map(step => step.start));
      const end = Math.max(...hinge.animSteps.map(step => step.end));
      const direction = Math.sign(hinge.animSteps.reduce((sum, step) => sum + step.deltaDeg, 0)) || Math.sign(hinge.defaultAngle) || 1;
      const targetDeg = hasCustomAngle ? customTargetDeg : (direction * 90);
      const t = Math.max(0, Math.min(1, (progressT-start)/Math.max(1e-5, end-start)));
      return +(targetDeg * t * t * (3 - 2 * t)).toFixed(2);
    }

    const maxDeg = hasCustomAngle ? customTargetDeg : ((Math.sign(hinge.defaultAngle) || 1) * 90);

    let localT = progressT;
    if (sequenceMode === 'phased' && childFace) {
      let start = 0.0, end = 1.0;
      switch (childFace.role) {
        case 'BODY':
        case 'GLUE_FLAP':
          start = 0.0; end = 0.36;
          break;
        case 'FLAP_INNER_BOTTOM':
          start = 0.30; end = 0.56;
          break;
        case 'FLAP_OUTER_BOTTOM':
          start = 0.50; end = 0.74;
          break;
        case 'FLAP_INNER_TOP':
          start = 0.68; end = 0.86;
          break;
        case 'FLAP_OUTER_TOP':
          start = 0.80; end = 1.00;
          break;
        default:
          start = 0.0; end = 0.65;
      }
      const raw = (progressT - start) / (end - start);
      const clamped = Math.max(0, Math.min(1, raw));
      localT = clamped * clamped * (3 - 2 * clamped);
    }

    return +(maxDeg * localT).toFixed(2);
  }

  /**
   * Aplica las rotaciones 3D de todas las bisagras estrictamente alrededor del centro del espesor (z = 0).
   */
  function applyFoldAngles() {
    if (!state.dieline || !dielineRootGroup) return;

    for (const [hingeId, data] of pivotMap.entries()) {
      const { pivotGroup, axis3d, basePos } = data;
      const deg = state.hingeAngles[hingeId] !== undefined ? state.hingeAngles[hingeId] : 0;
      const rad = THREE.MathUtils.degToRad(deg);

      // Rotación pura alrededor del eje de la línea roja en el centro exacto del espesor (z = 0)
      // Sentido invertido (-rad) para plegar hacia el interior (-Z) manteniendo el exterior (+Z) sin espejar
      pivotGroup.position.copy(basePos);
      pivotGroup.setRotationFromAxisAngle(axis3d, -rad);
    }

    // The root is the support panel ("apoyo") identified in 2D. Its exterior (+Z)
    // faces down (-Y) onto the floor and its interior (-Z) faces up (+Y).
    dielineRootGroup.rotation.set(Math.PI / 2, 0, 0);
    dielineRootGroup.position.set(0, 0, 0);

    dielineRootGroup.updateMatrixWorld(true);
    const baseMesh = faceMeshMap.get(state.dieline.rootFaceId)?.mesh;
    if (baseMesh) {
      const baseBox = new THREE.Box3().setFromObject(baseMesh);
      const center = baseBox.getCenter(new THREE.Vector3());
      dielineRootGroup.position.set(-center.x, -baseBox.min.y, -center.z);
    }

    update3DBoundingBoxDimensions();
    mark3DDirty();
    render2FDieline();
  }

  function setMasterFold(t) {
    state.masterFold = Math.max(0, Math.min(1, t));

    const masterSlider = document.getElementById('master-fold-slider');
    const masterNum = document.getElementById('master-fold-num');
    const pctVal = Math.round(state.masterFold * 100);
    if (masterSlider) masterSlider.value = pctVal;
    if (masterNum && document.activeElement !== masterNum) masterNum.value = pctVal;

    if (!state.dieline) return;

    const faceById = new Map();
    for (const f of state.dieline.faces) faceById.set(f.id, f);

    for (const h of state.dieline.hinges) {
      const child = faceById.get(h.childFaceId);
      const angle = computeHingeAngleAtProgress(h, child, state.masterFold, state.foldSequenceMode);
      state.hingeAngles[h.id] = angle;

      const hSlider = document.getElementById(`hinge-slider-${h.id}`);
      const hNum = document.getElementById(`hinge-num-${h.id}`);
      if (hSlider) hSlider.value = angle;
      if (hNum && document.activeElement !== hNum) hNum.value = Math.round(angle);
    }

    applyFoldAngles();
  }

  // ============================================================================
  // EXPORTACIÓN .GLB PARA BLENDER (ESCALA 1:1 EN MM + ANIMACIÓN DE PLEGADO)
  // ============================================================================
  function buildBlenderAnimationClips() {
    if (!state.dieline) return [];

    // 1. Clip Principal: Plegado Completo por Fases (0% a 100% en 5.0 segundos, 60 pasos)
    const durationFold = 5.0;
    const numSamples = 60;
    const timesFold = new Float32Array(numSamples + 1);
    for (let k = 0; k <= numSamples; k++) {
      timesFold[k] = +((k / numSamples) * durationFold).toFixed(4);
    }

    // 2. Clip Ciclo Ida y Vuelta: Plegar (0s-4s) -> Pausa cerrada (4s-5s) -> Desplegar (5s-9s)
    const cycleSamples = 90;
    const durationCycle = 9.0;
    const timesCycle = new Float32Array(cycleSamples + 1);
    for (let k = 0; k <= cycleSamples; k++) {
      timesCycle[k] = +((k / cycleSamples) * durationCycle).toFixed(4);
    }

    const tracksFold = [];
    const tracksCycle = [];
    const qTemp = new THREE.Quaternion();

    for (const [hingeId, data] of pivotMap.entries()) {
      const { pivotGroup, axis3d, hinge, childFace } = data;

      // Valores de cuaternión para el clip de plegado 0% -> 100%
      const quatValuesFold = new Float32Array((numSamples + 1) * 4);
      for (let k = 0; k <= numSamples; k++) {
        const progress = k / numSamples;
        const deg = computeHingeAngleAtProgress(hinge, childFace, progress, 'phased');
        qTemp.setFromAxisAngle(axis3d, -THREE.MathUtils.degToRad(deg));
        quatValuesFold[k * 4 + 0] = qTemp.x;
        quatValuesFold[k * 4 + 1] = qTemp.y;
        quatValuesFold[k * 4 + 2] = qTemp.z;
        quatValuesFold[k * 4 + 3] = qTemp.w;
      }
      tracksFold.push(
        new THREE.QuaternionKeyframeTrack(`${pivotGroup.name}.quaternion`, timesFold, quatValuesFold)
      );

      // Valores de cuaternión para el clip de ciclo ida y vuelta
      const quatValuesCycle = new Float32Array((cycleSamples + 1) * 4);
      for (let k = 0; k <= cycleSamples; k++) {
        const tSec = timesCycle[k];
        let progress = 0;
        if (tSec <= 4.0) {
          progress = tSec / 4.0;
        } else if (tSec <= 5.0) {
          progress = 1.0;
        } else {
          progress = Math.max(0, 1.0 - (tSec - 5.0) / 4.0);
        }
        const deg = computeHingeAngleAtProgress(hinge, childFace, progress, 'phased');
        qTemp.setFromAxisAngle(axis3d, -THREE.MathUtils.degToRad(deg));
        quatValuesCycle[k * 4 + 0] = qTemp.x;
        quatValuesCycle[k * 4 + 1] = qTemp.y;
        quatValuesCycle[k * 4 + 2] = qTemp.z;
        quatValuesCycle[k * 4 + 3] = qTemp.w;
      }
      tracksCycle.push(
        new THREE.QuaternionKeyframeTrack(`${pivotGroup.name}.quaternion`, timesCycle, quatValuesCycle)
      );
    }

    const clipFold = new THREE.AnimationClip('01_Plegado_Caja_Por_Fases', durationFold, tracksFold);
    const clipCycle = new THREE.AnimationClip('02_Ciclo_Plegado_Y_Desplegado', durationCycle, tracksCycle);
    return [clipFold, clipCycle];
  }

  function buildSingleMeshExport() {
    // One rigidly weighted mesh and a hierarchical bone for each fold axis.
    // Bind in the flat rest pose, then animate local bone rotations only.
    const source = dielineRootGroup.clone(true);
    source.traverse(object => { if (object.userData?.isCADHelper) object.visible = false; });
    const pivots = Array.from(pivotMap.values(), data => ({...data, object:source.getObjectByName(data.pivotGroup.name)}));
    for (const data of pivots) data.object.quaternion.identity();
    const baseBone = new THREE.Bone();
    baseBone.name = 'Base_Troquel';
    baseBone.position.copy(source.position).multiplyScalar(.001);
    baseBone.quaternion.copy(source.quaternion);
    baseBone.scale.copy(source.scale);
    const bones = [baseBone], boneByPivot = new Map(), boneIndex = new Map([[baseBone, 0]]);
    for (const data of pivots) {
      const bone = new THREE.Bone();
      bone.name = data.object.name;
      bone.position.copy(data.object.position).multiplyScalar(.001);
      boneByPivot.set(data.object, bone);
      boneIndex.set(bone, bones.length);
      bones.push(bone);
    }
    function parentBone(object) {
      for (let parent=object.parent; parent && parent!==source; parent=parent.parent) {
        if (boneByPivot.has(parent)) return boneByPivot.get(parent);
      }
      return baseBone;
    }
    for (const data of pivots) parentBone(data.object).add(boneByPivot.get(data.object));
    source.updateMatrixWorld(true);
    const parts = [], materials = [], materialIds = new Map();
    let vertexCount = 0;
    source.traverseVisible(object => {
      if (!object.isMesh || !object.geometry?.attributes.position) return;
      parts.push({object, offset: vertexCount});
      vertexCount += object.geometry.attributes.position.count;
    });
    if (!vertexCount) throw new Error('El troquel no contiene una malla exportable.');
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const colors = new Float32Array(vertexCount * 3);
    const skinIndices = new Uint16Array(vertexCount * 4);
    const skinWeights = new Float32Array(vertexCount * 4);
    const materialIndices = [];
    for (const {object, offset} of parts) {
      const geometry = object.geometry, count = geometry.attributes.position.count;
      const uv = geometry.attributes.uv, color = geometry.attributes.color;
      for (let i = 0; i < count; i++) {
        skinIndices[(offset+i)*4] = boneIndex.get(parentBone(object));
        skinWeights[(offset+i)*4] = 1;
        uvs[(offset+i)*2] = uv ? uv.getX(i) : 0;
        uvs[(offset+i)*2+1] = uv ? uv.getY(i) : 0;
        colors[(offset+i)*3] = color ? color.getX(i) : 1;
        colors[(offset+i)*3+1] = color ? color.getY(i) : 1;
        colors[(offset+i)*3+2] = color ? color.getZ(i) : 1;
      }
      const slots = Array.isArray(object.material) ? object.material : [object.material];
      const groups = Array.isArray(object.material) ? geometry.groups : [{start:0, count:geometry.index?.count ?? count, materialIndex:0}];
      for (const group of groups) {
        const material = slots[group.materialIndex];
        if (!material) continue;
        if (!materialIds.has(material)) {
          materialIds.set(material, materials.length);
          const copy = material.clone();
          copy.skinning = true;
          materials.push(copy); materialIndices.push([]);
        }
        const indices = materialIndices[materialIds.get(material)];
        for (let i = group.start; i < group.start + group.count; i++) {
          indices.push(offset + (geometry.index ? geometry.index.getX(i) : i));
        }
      }
    }
    const point = new THREE.Vector3(), normalMatrix = new THREE.Matrix3();
    function sampleGeometry(positionOutput, normalOutput) {
      source.updateMatrixWorld(true);
      for (const {object, offset} of parts) {
        const attrs = object.geometry.attributes;
        normalMatrix.getNormalMatrix(object.matrixWorld);
        for (let i = 0; i < attrs.position.count; i++) {
          const j = (offset+i)*3;
          point.fromBufferAttribute(attrs.position, i).applyMatrix4(object.matrixWorld).multiplyScalar(0.001);
          positionOutput[j] = point.x;
          positionOutput[j+1] = point.y;
          positionOutput[j+2] = point.z;
          if (attrs.normal) point.fromBufferAttribute(attrs.normal, i).applyNormalMatrix(normalMatrix);
          else point.set(0, 1, 0);
          normalOutput[j] = point.x;
          normalOutput[j+1] = point.y;
          normalOutput[j+2] = point.z;
        }
      }
    }
    sampleGeometry(positions, normals);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndices, 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4));
    const indices = [];
    for (let i = 0; i < materialIndices.length; i++) {
      geometry.addGroup(indices.length, materialIndices[i].length, i);
      for (const index of materialIndices[i]) indices.push(index);
    }
    geometry.setIndex(indices);
    const root = new THREE.SkinnedMesh(geometry, materials);
    root.name = 'Troquel_Malla_Unica';
    root.add(baseBone);
    root.updateMatrixWorld(true);
    root.bind(new THREE.Skeleton(bones));
    for (const data of pivots) {
      const angle = Math.max(-180, Math.min(180, state.hingeAngles[data.hinge.id] || 0));
      boneByPivot.get(data.object).setRotationFromAxisAngle(data.axis3d, -THREE.MathUtils.degToRad(angle));
    }
    root.updateMatrixWorld(true);
    root.skeleton.update();
    root.userData = {
      units: 'meters',
      preserveInitialPose: true,
      boardCode: state.boardCode,
      thicknessMm: UserLibrary.boardThicknessMm[state.boardCode],
      dimensionsMm: { length: state.paramL, width: state.paramW, height: state.paramH },
      foldOrderSteps: state.foldOrderSteps || 0,
      customFoldOrder: { ...(state.customFoldOrder || {}) },
      customHingeTargetAngles: { ...(state.customHingeTargetAngles || {}) }
    };
    return {root, clips:buildBlenderAnimationClips()};
  }

  async function waitForExportTextures() {
    const pending = new Set();
    dielineRootGroup?.traverse(object => {
      for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
        const loaded = textureLoads.get(material?.map);
        if (loaded) pending.add(loaded);
      }
    });
    await Promise.all(pending);
  }

  async function exportGLBForBlender() {
    if(state.dieline?.vector3DStale){alert('Cierra los contornos del plano antes de exportar el modelo 3D.');return;}
    if (!dielineRootGroup || !THREE.GLTFExporter) {
      alert('El exportador GLTF/GLB no está disponible.');
      return;
    }

    try { await waitForExportTextures(); }
    catch (error) { alert(error.message); return; }
    const {root:exportRoot, clips} = buildSingleMeshExport();
    const exporter = new THREE.GLTFExporter();

    exporter.parse(
      exportRoot,
      (result) => {

        if (result instanceof ArrayBuffer) {
          const blob = new Blob([result], { type: 'model/gltf-binary' });
          const baseName = state.fileName.replace(/\.[^.]+$/, '');
          saveExport(blob, `${baseName}_${state.boardId}_${state.boardCode}_Animado_Blender.glb`);
        }
      },
      {
        binary: true,
        animations: clips,
        onlyVisible: true,
        truncateDrawRange: false,
        embedImages: true
      }
    );
  }

  async function buildClientGLB() {
    if (!dielineRootGroup || !state.dieline?.faces.length || state.dieline.vector3DStale) {
      return Promise.reject(new Error('Cierra los contornos y comprueba el modelo 3D antes de publicarlo.'));
    }
    if (!THREE.GLTFExporter) return Promise.reject(new Error('No está disponible el exportador GLB.'));
    await waitForExportTextures();
    const {root, clips} = buildSingleMeshExport();
    root.userData.clientViewer = true;
    return new Promise((resolve, reject) => {
      try {
        new THREE.GLTFExporter().parse(root, result => {
          if (result instanceof ArrayBuffer) resolve(result);
          else reject(new Error('No se ha podido generar el archivo GLB.'));
        }, { binary: true, animations: clips, onlyVisible: true, embedImages: true });
      } catch (error) { reject(error); }
    });
  }

  function setupClientPublishing() {
    const dialog = document.getElementById('publish-client-dialog');
    const form = document.getElementById('publish-client-form');
    if (!dialog || !form) return;
    const input = document.getElementById('publish-client-key');
    const status = document.getElementById('publish-client-status');
    const submit = document.getElementById('publish-client-submit');
    const close = document.getElementById('publish-client-close');
    const resultPanel = document.getElementById('publish-client-result');
    const share = document.getElementById('publish-client-share');
    let publishing = false;
    function openPublishingDialog() {
      status.textContent = '';
      status.dataset.error = 'false';
      resultPanel.hidden = true;
      submit.disabled = false;
      if (!state.dieline?.faces.length || state.dieline.vector3DStale) {
        status.dataset.error = 'true';
        status.textContent = 'Abre una caja y cierra sus contornos antes de publicarla.';
        submit.disabled = true;
      }
      dialog.showModal();
      input.focus();
    }
    document.getElementById('menu-publish-client')?.addEventListener('click', openPublishingDialog);
    document.getElementById('btn-publish-client')?.addEventListener('click', openPublishingDialog);
    close.addEventListener('click', () => { if (!publishing) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (publishing) event.preventDefault(); });
    document.getElementById('publish-client-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(share.value); status.textContent = 'Enlace y clave copiados.'; }
      catch (_) { share.focus(); share.select(); status.textContent = 'Pulsa Ctrl+C para copiar los datos seleccionados.'; }
    });
    input.addEventListener('input', () => { resultPanel.hidden = true; submit.disabled = false; });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (publishing) return;
      let filename;
      try { filename = ClientPublishing.modelFilename(input.value); }
      catch (error) { status.dataset.error = 'true'; status.textContent = error.message; input.focus(); return; }
      publishing = true;
      submit.disabled = input.disabled = close.disabled = true;
      status.dataset.error = 'false';
      resultPanel.hidden = true;
      status.textContent = 'Generando y subiendo la caja…';
      try {
        const data = Array.from(new Uint8Array(await buildClientGLB()));
        let result;
        if (window.__TAURI__?.core?.invoke) {
          result = await window.__TAURI__.core.invoke('publish_client_model', { filename, data });
        } else {
          if (!/^https?:$/.test(location.protocol) || !['localhost', '127.0.0.1'].includes(location.hostname)) throw new Error('Publica desde la aplicación de escritorio o el servidor local.');
          const response = await fetch('/api/publish-client-model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename, data }) });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || 'No se pudo publicar la caja.');
          result = body;
        }
        share.value = `Visor: ${result.url}\nClave: ${result.key}`;
        resultPanel.hidden = false;
        status.textContent = 'Caja subida. Abriendo el visor web... (GitHub Pages puede tardar unos minutos en desplegar el nuevo modelo).';
        const openUrl = () => {
          if (window.__TAURI__?.core?.invoke) {
            window.__TAURI__.core.invoke('open_browser_url', { url: result.url }).catch(() => {});
          } else {
            try { window.open(result.url, '_blank'); } catch (_) {}
          }
        };
        const openBtn = document.getElementById('publish-client-open');
        if (openBtn) openBtn.onclick = openUrl;
        openUrl();
      } catch (error) {
        status.dataset.error = 'true';
        status.textContent = String(error.message || error);
      } finally {
        publishing = false;
        input.disabled = close.disabled = false;
        submit.disabled = !resultPanel.hidden;
      }
    });
  }

  async function createBlendScene() {
    const button=document.getElementById('btn-create-blend');
    if(!window.__TAURI__?.core?.invoke){alert('Abre la aplicación de escritorio para crear la escena en Blender.');return;}
    if(!dielineRootGroup || !state.dieline?.faces.length || state.dieline.vector3DStale){alert('Cierra los contornos antes de crear el archivo Blender.');return;}
    button.disabled=true;button.textContent='Creando escena en Blender…';
    try {
      await waitForExportTextures();
      const exported=buildSingleMeshExport(),root=exported.root;
      const clips=exported.clips.filter(c=>c.name.startsWith('02_'));
      const result=await new Promise(resolve=>new THREE.GLTFExporter().parse(root,resolve,{binary:true,animations:clips,onlyVisible:true,embedImages:true}));
      if(!(result instanceof ArrayBuffer))throw Error('No se ha podido generar el modelo GLB.');
      const path=await window.__TAURI__.core.invoke('create_blend',{data:Array.from(new Uint8Array(result))});
      alert('Escena Blender guardada en el Escritorio:\n'+path);
    }catch(error){alert('No se pudo crear el archivo .blend: '+(error.message||error));}
    finally{button.disabled=false;button.textContent='CREAR .blend';}
  }

  // ============================================================================
  // COTAS Y DIMENSIONES 3D EN TIEMPO REAL (BOUNDING BOX EN MM)
  // ============================================================================
  function update3DBoundingBoxDimensions() {
    if (!bboxHelperGroup || !dielineRootGroup) return;

    while (bboxHelperGroup.children.length > 0) {
      bboxHelperGroup.remove(bboxHelperGroup.children[0]);
    }

    dielineRootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(dielineRootGroup);
    if (box.isEmpty()) return;

    const size = new THREE.Vector3();
    box.getSize(size);

    const dim3dEl = document.getElementById('hud-3d-dims');
    if (dim3dEl) {
      dim3dEl.textContent = `${size.x.toFixed(1)} × ${size.z.toFixed(1)} × ${size.y.toFixed(1)} mm`;
    }

  }

  // ============================================================================
  // ASIGNACIÓN Y GESTIÓN DE COTAS POR ÁREA (DIANA 🎯 Y HIT-TESTING DE COTAS)
  // ============================================================================
  function applyPickedDimensionFace(dimKey, face) {
    if (!state.dieline || !face || !face.bounds) return;
    recordUndoState();
    const b = face.bounds;
    let val = 0;
    if (dimKey === 'H') {
      val = +(b.height > 0 ? b.height : 60).toFixed(1);
      state.paramH = val;
      const inp = document.getElementById('input-height');
      if (inp) inp.value = val;
    } else if (dimKey === 'L') {
      val = +(b.width > 0 ? b.width : 200).toFixed(1);
      state.paramL = val;
      const inp = document.getElementById('input-length');
      if (inp) inp.value = val;
    } else if (dimKey === 'W') {
      val = +(b.width > 0 ? b.width : 150).toFixed(1);
      state.paramW = val;
      const inp = document.getElementById('input-width');
      if (inp) inp.value = val;
    }

    // Posicionamiento de flecha sobre el área seleccionada
    let arrow;
    if (dimKey === 'H') {
      const xH = b.minX + Math.min(25, b.width * 0.4);
      arrow = {
        lineName: 'H',
        lineLength: val,
        p1: { x: xH, y: b.minY },
        p2: { x: xH, y: b.maxY },
        tpointer: { x: xH, y: (b.minY + b.maxY) * 0.5, value: 'H=' + val },
        faceId: face.id,
        isMain: true
      };
    } else {
      const yMid = b.minY + b.height * 0.5;
      arrow = {
        lineName: dimKey,
        lineLength: val,
        p1: { x: b.minX, y: yMid },
        p2: { x: b.maxX, y: yMid },
        tpointer: { x: (b.minX + b.maxX) * 0.5, y: yMid, value: `${dimKey}=${val}` },
        faceId: face.id,
        isMain: true
      };
    }

    if (!Array.isArray(state.dieline.sizeArrowData)) state.dieline.sizeArrowData = [];
    state.dieline.sizeArrowData = state.dieline.sizeArrowData.filter(a => a.lineName !== dimKey);
    state.dieline.sizeArrowData.push(arrow);

    persistDimensionAnchors();

    // Cancelar estado de diana
    state.pickingDimensionArea = null;
    ['l', 'w', 'h'].forEach(k => {
      document.getElementById('btn-pick-dim-' + k)?.classList.remove('active-target');
    });
    const c2d = document.getElementById('canvas-2d');
    if (c2d && c2d.style) c2d.style.cursor = 'default';

    if (state.dimensionDisplayMode === 'none') {
      state.dimensionDisplayMode = 'main';
      const switchEl = document.getElementById('dimension-mode-switch');
      if (switchEl) {
        switchEl.querySelectorAll('.seg-btn-3').forEach(b => {
          b.classList.toggle('active', b.dataset.mode === 'main');
        });
      }
    }

    vectorMessage(`Área '${face.name || face.label || face.id}' asignada a la cota ${dimKey} (${val} mm).`);
    render2FDieline();
  }

  function hitTestArrow(model, p, tol = 8) {
    if (!model) return null;
    const dimMode = state.dimensionDisplayMode || 'main';
    if (dimMode === 'none') return null;
    const list = (dimMode === 'all')
      ? [...(model.outsideArrowData || []), ...(model.sizeArrowData || [])]
      : (model.sizeArrowData || []);
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      if (!a || !a.p1 || !a.p2) continue;
      const d = distPointToSegment(p, a.p1, a.p2);
      if (d <= tol) return a;
      if (a.tpointer && Math.hypot(p.x - a.tpointer.x, p.y - a.tpointer.y) <= tol * 1.6) {
        return a;
      }
    }
    return null;
  }

  // ============================================================================
  // VISOR CAD 2D INTERACTIVO (CANVAS 2D CON COTA 1:1, CORTE AZUL Y DOBLEZ ROJO)
  // ============================================================================
  function init2DCanvasInteractions() {
    const canvas = document.getElementById('canvas-2d');
    if (!canvas) return;
    if (canvas.style) canvas.style.cursor = AUTOCAD_CROSSHAIR_CURSOR;

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (vectorEditing && vectorTool === 'array' && vectorDraft?.arrayCenter) {
        const countInp = document.getElementById('vector-array-count');
        if (countInp) {
          const cur = Math.max(1, Math.min(360, Math.round(Number(countInp.value) || 1)));
          const next = Math.max(1, Math.min(360, cur + (e.deltaY < 0 ? 1 : -1)));
          countInp.value = String(next);
          vectorMessage(`Array: ${next} copia(s).`);
          scheduleRender2D(false);
        }
        return;
      }
      zoom2D(e.deltaY < 0 ? 1.12 : 1/1.12, e);
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
      if (state.selectingChamferFlaps && e.button === 0) {
        const face = hitTest2DCanvas(e);
        if (face) selectFace(face.id);
        e.preventDefault();
        return;
      }
      if (state.activeFoldOrderStep && e.button === 0) {
        const hitFace = hitTest2DCanvas(e);
        if (hitFace) {
          toggleFaceInActiveFoldStep(hitFace.id);
        }
        return;
      }
      if (state.pickingBaseMode && e.button === 0) {
        const hitFace = hitTest2DCanvas(e);
        if (hitFace) {
          setBaseFace(hitFace.id);
        }
        return;
      }
      if (state.pickingSupportMode && e.button === 0) {
        const hitFace = hitTest2DCanvas(e);
        if (hitFace) {
          setSupportFace(hitFace.id);
        }
        return;
      }
      if (state.pickingDimensionArea && e.button === 0) {
        const hitFace = hitTest2DCanvas(e);
        if (hitFace) {
          applyPickedDimensionFace(state.pickingDimensionArea, hitFace);
          return;
        }
      }
      if (state.hingeSelectionMode && state.toolMode !== 'pan' && e.button === 0) {
        const rawP = vectorWorldPoint(e, canvas);
        if (state.dieline?.hinges?.length) {
          let closestH = null;
          const tf = get2DTransform(canvas, state.dieline.bounds);
          const screenTolMm = 20 / (tf.scale || 1);
          let minDist = Math.max(25, screenTolMm);
          for (const h of state.dieline.hinges) {
            const d = distPointToSegment(rawP, h.p1, h.p2);
            if (d < minDist) {
              minDist = d;
              closestH = h;
            }
          }
          if (closestH) {
            if (state.selectedHinges.has(closestH.id)) {
              state.selectedHinges.delete(closestH.id);
            } else {
              state.selectedHinges.add(closestH.id);
            }
            updateHingeSelectionUI();
            updateSelectionHighlight();
            render2FDieline();
            return;
          }
        }
      }
      if (vectorEditing && !state.artworkEditing && state.toolMode !== 'pan' && e.button === 0) {
        const rawP = vectorWorldPoint(e, canvas);
        const face = state.dieline?.faces?.[vectorSelection?.face];
        const hole = face?.holes?.[vectorSelection?.index];
        if (vectorSelection?.type === 'hole' && hole && vectorInside(rawP, hole)) {
          holeDrag = { startX: rawP.x, startY: rawP.y, curX: rawP.x, curY: rawP.y, hole };
          return;
        }
        if (vectorTool === 'pen') {
          const tf = get2DTransform(canvas, getCanvasBounds(state.dieline));
          const ratio = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
          const ctrlTol = 12 * ratio / (tf.scale || 1);
          const snapP = vectorWorldPoint(e, canvas, true);
          const kind = document.getElementById('vector-kind')?.value === 'fold' ? 'fold' : 'cut';
          if (!vectorDraft?.penPath) {
            const ctrlHit = VectorCAD.hitBezierControl(state.dieline, rawP, ctrlTol);
            if (ctrlHit) {
              penDrag = { mode: 'editHandle', ...ctrlHit };
              render2FDieline();
              return;
            }
            const newPath = {
              id: 'pen-' + Date.now() + '-' + Math.random().toString(36).slice(2),
              kind,
              closed: false,
              nodes: [{ x: snapP.x, y: snapP.y, handleIn: null, handleOut: null }]
            };
            vectorDraft = { penPath: newPath };
            penDrag = { mode: 'newNode', path: newPath, nodeIndex: 0 };
            vectorPointer = snapP;
            render2FDieline();
            return;
          }
          const penPath = vectorDraft.penPath;
          const first = penPath.nodes[0];
          if (penPath.nodes.length >= 2 && first && Math.hypot(rawP.x - first.x, rawP.y - first.y) <= ctrlTol) {
            penPath.closed = true;
            penDrag = { mode: 'closeHandle', path: penPath, nodeIndex: 0 };
            render2FDieline();
            return;
          }
          penPath.nodes.push({ x: snapP.x, y: snapP.y, handleIn: null, handleOut: null });
          penDrag = { mode: 'newNode', path: penPath, nodeIndex: penPath.nodes.length - 1 };
          vectorPointer = snapP;
          render2FDieline();
          return;
        }
        if (vectorTool === 'select') {
          const tf = get2DTransform(canvas, getCanvasBounds(state.dieline));
          const ratio = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
          const ctrlHit = VectorCAD.hitBezierControl(state.dieline, rawP, 12 * ratio / (tf.scale || 1));
          if (ctrlHit) {
            penDrag = { mode: 'editHandle', ...ctrlHit };
            render2FDieline();
            return;
          }
          const arrowHit = hitTestArrow(state.dieline, rawP, 12 / (tf.scale || 1));
          if (arrowHit) {
            vectorSelection = { type: 'dimension', arrow: arrowHit };
            vectorRefreshControls();
            return;
          }
          boxSelectCandidate = { startX: rawP.x, startY: rawP.y, curX: rawP.x, curY: rawP.y, e, mode: 'select' };
          return;
        }
        if (vectorTool === 'erase' || vectorTool === 'erase-partial') {
          boxSelectCandidate = { startX: rawP.x, startY: rawP.y, curX: rawP.x, curY: rawP.y, e, mode: vectorTool };
          return;
        }
        vectorCanvasClick(e);
        return;
      }
      if (state.artwork && state.artworkEditing && state.toolMode !== 'pan' && e.button === 0 && !e.shiftKey) {
        const tf = get2DTransform(canvas, state.dieline.bounds), rect = canvas.getBoundingClientRect();
        const ratio = canvas.width/rect.width;
        const wx = tf.toWorldX((e.clientX-rect.left)*ratio), wy = tf.toWorldY((e.clientY-rect.top)*ratio);
        if (state.artworks.length > 1) {
          for (let i = state.artworks.length - 1; i >= 0; i--) {
            const uv = ArtworkLayout.imageUV({ x: wx, y: wy }, state.artworks[i]);
            if (uv.u >= 0 && uv.u <= 1 && uv.v >= 0 && uv.v <= 1) {
              setActiveArtworkIndex(i);
              break;
            }
          }
        }
        artworkDrag = {x:wx, y:wy, centerX:state.artwork.centerX,centerY:state.artwork.centerY};
        e.preventDefault();return;
      }
      const rawP = vectorWorldPoint(e, canvas);
      const tf = get2DTransform(canvas, state.dieline.bounds);
      const arrowHit = hitTestArrow(state.dieline, rawP, 12 / (tf.scale || 1));
      if (arrowHit && state.toolMode === 'select' && e.button === 0 && !e.shiftKey) {
        if (!vectorEditing) {
          document.getElementById('vector-tool-select')?.click();
          vectorEditing = true;
        }
        vectorSelection = { type: 'dimension', arrow: arrowHit };
        vectorRefreshControls();
        return;
      }
      const hitFace = hitTest2DCanvas(e);
      if (state.toolMode === 'select' && hitFace && e.button === 0) {
        selectFace(hitFace.id, e.shiftKey);
      }
      state.view2D.isDragging = state.toolMode === 'pan' || (!vectorEditing && e.shiftKey && !hitFace) || e.button === 1;
      state.view2D.lastX = e.clientX;
      state.view2D.lastY = e.clientY;
    });

    canvas.addEventListener('pointerleave', () => {
      if (lastCanvas2DMouse.over) {
        lastCanvas2DMouse.over = false;
        render2FDieline();
      }
    });

    window.addEventListener('pointermove', (e) => {
      const cRect = canvas ? canvas.getBoundingClientRect() : null;
      const isOverCanvas = Boolean(cRect && e.clientX >= cRect.left && e.clientX <= cRect.right && e.clientY >= cRect.top && e.clientY <= cRect.bottom);
      if (state.dieline && canvas && cRect) {
        if (isOverCanvas) {
          const ratio = canvas.width / Math.max(1, cRect.width);
          const wp = vectorWorldPoint(e, canvas);
          lastCanvas2DMouse = {
            x: wp.x,
            y: wp.y,
            screenX: (e.clientX - cRect.left) * ratio,
            screenY: (e.clientY - cRect.top) * ratio,
            over: true
          };
        } else if (lastCanvas2DMouse.over) {
          lastCanvas2DMouse.over = false;
          scheduleRender2D(false);
        }
      }
      if (penDrag && state.dieline) {
        const cur = vectorWorldPoint(e, canvas);
        const tf = get2DTransform(canvas, getCanvasBounds(state.dieline));
        if (penDrag.mode === 'newNode' || penDrag.mode === 'closeHandle') {
          const node = penDrag.path.nodes[penDrag.nodeIndex];
          if (node && Math.hypot(cur.x - node.x, cur.y - node.y) > 2 / (tf.scale || 1)) {
            node.handleOut = { x: cur.x, y: cur.y };
            node.handleIn = { x: 2 * node.x - cur.x, y: 2 * node.y - cur.y };
          }
          vectorPointer = cur;
          scheduleRender2D(false);
          return;
        }
        if (penDrag.mode === 'editHandle') {
          const path = (state.dieline.bezierPaths || []).find(bp => bp.id === penDrag.pathId);
          const node = path?.nodes?.[penDrag.nodeIndex];
          if (path && node) {
            if (penDrag.part === 'anchor') {
              const snappedAnchor = vectorWorldPoint(e, canvas, true);
              const dx = snappedAnchor.x - node.x, dy = snappedAnchor.y - node.y;
              node.x = snappedAnchor.x; node.y = snappedAnchor.y;
              if (node.handleIn) { node.handleIn.x += dx; node.handleIn.y += dy; }
              if (node.handleOut) { node.handleOut.x += dx; node.handleOut.y += dy; }
              vectorPointer = snappedAnchor;
            } else if (penDrag.part === 'handleOut') {
              node.handleOut = { x: cur.x, y: cur.y };
              if (!e.altKey && node.handleIn) {
                const vx = cur.x - node.x, vy = cur.y - node.y;
                const vLen = Math.hypot(vx, vy);
                const inLen = Math.hypot(node.handleIn.x - node.x, node.handleIn.y - node.y);
                if (vLen > 1e-4) {
                  node.handleIn = { x: node.x - (vx / vLen) * inLen, y: node.y - (vy / vLen) * inLen };
                }
              }
            } else if (penDrag.part === 'handleIn') {
              node.handleIn = { x: cur.x, y: cur.y };
              if (!e.altKey && node.handleOut) {
                const vx = cur.x - node.x, vy = cur.y - node.y;
                const vLen = Math.hypot(vx, vy);
                const outLen = Math.hypot(node.handleOut.x - node.x, node.handleOut.y - node.y);
                if (vLen > 1e-4) {
                  node.handleOut = { x: node.x - (vx / vLen) * outLen, y: node.y - (vy / vLen) * outLen };
                }
              }
            }
            const res = VectorCAD.upsertBezierPath(state.dieline, path);
            state.dieline = res.model;
            scheduleRender2D(true);
          }
          return;
        }
      }
      if (holeDrag) {
        const p = vectorWorldPoint(e, canvas);
        let dx = p.x - holeDrag.startX, dy = p.y - holeDrag.startY;
        if (e.shiftKey) {
          if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0;
        }
        holeDrag.curX = holeDrag.startX + dx;
        holeDrag.curY = holeDrag.startY + dy;
        const dxInput = document.getElementById('vector-hole-dx');
        const dyInput = document.getElementById('vector-hole-dy');
        if (dxInput) dxInput.value = dx.toFixed(1);
        if (dyInput) dyInput.value = dy.toFixed(1);
        scheduleRender2D(false);
        return;
      }
      if (boxSelectCandidate) {
        const rawP = vectorWorldPoint(e, canvas);
        if (Math.hypot(rawP.x - boxSelectCandidate.startX, rawP.y - boxSelectCandidate.startY) > 2) {
          boxSelect = boxSelectCandidate;
          boxSelect.curX = rawP.x;
          boxSelect.curY = rawP.y;
          const box = {
            minX: Math.min(boxSelect.startX, boxSelect.curX),
            maxX: Math.max(boxSelect.startX, boxSelect.curX),
            minY: Math.min(boxSelect.startY, boxSelect.curY),
            maxY: Math.max(boxSelect.startY, boxSelect.curY)
          };
          boxSelect.selectedItems = VectorCAD.selectInBox(state.dieline, box);
          scheduleRender2D(false);
          return;
        }
      }
      if (artworkDrag && state.artwork) {
        const tf=get2DTransform(canvas,state.dieline.bounds),rect=cRect||canvas.getBoundingClientRect(),ratio=canvas.width/rect.width;
        state.artwork.centerX=artworkDrag.centerX+tf.toWorldX((e.clientX-rect.left)*ratio)-artworkDrag.x;
        state.artwork.centerY=artworkDrag.centerY+tf.toWorldY((e.clientY-rect.top)*ratio)-artworkDrag.y;
        scheduleArtworkRefresh();syncArtworkControls();return;
      }
      if (state.view2D.isDragging) {
        const dx = e.clientX - state.view2D.lastX;
        const dy = e.clientY - state.view2D.lastY;
        state.view2D.lastX = e.clientX;
        state.view2D.lastY = e.clientY;
        state.view2D.panX += dx;
        state.view2D.panY += dy;
        scheduleRender2D(true);
        return;
      }

      if (vectorEditing && state.toolMode !== 'pan') {
        if (isOverCanvas) {
          vectorPointer=vectorWorldPoint(e,canvas,true);
          if (vectorDraft?.point && e.shiftKey && (vectorTool === 'line' || vectorTool === 'dimension')) {
            const dx = vectorPointer.x - vectorDraft.point.x, dy = vectorPointer.y - vectorDraft.point.y;
            if (Math.abs(dx) >= Math.abs(dy)) vectorPointer = { ...vectorPointer, y: vectorDraft.point.y };
            else vectorPointer = { ...vectorPointer, x: vectorDraft.point.x };
          } else if (vectorDraft?.point && e.shiftKey && vectorTool === 'rect') {
            const dx = vectorPointer.x - vectorDraft.point.x, dy = vectorPointer.y - vectorDraft.point.y;
            const side = Math.max(Math.abs(dx), Math.abs(dy));
            vectorPointer = {
              ...vectorPointer,
              x: vectorDraft.point.x + (dx >= 0 ? side : -side),
              y: vectorDraft.point.y + (dy >= 0 ? side : -side)
            };
          }
          moveShiftHeld = Boolean(e.shiftKey);
          moveCtrlHeld = Boolean(e.ctrlKey);
          if (!state.pickingBaseMode && !state.pickingSupportMode) {
            canvas.style.cursor = AUTOCAD_CROSSHAIR_CURSOR;
          }
          scheduleRender2D(false);
        }
        return;
      }
      if (isOverCanvas) {
        const hitFace = hitTest2DCanvas(e);
        const newHoverId = hitFace ? hitFace.id : null;
        canvas.style.cursor = state.view2D.isDragging
          ? 'grabbing'
          : ((state.pickingBaseMode || state.pickingSupportMode) ? 'crosshair' : AUTOCAD_CROSSHAIR_CURSOR);
        if (newHoverId !== state.hoveredFaceId) {
          state.hoveredFaceId = newHoverId;
          updateSelectionHighlight();
          scheduleRender2D(true);
        }
      }
    });

    window.addEventListener('pointerup', () => {
      state.view2D.isDragging = false;
      artworkDrag = null;
      if (penDrag) {
        const drag = penDrag;
        penDrag = null;
        if (drag.mode === 'closeHandle' && drag.path) {
          commitPenPath(drag.path);
          vectorDraft = null;
          vectorMessage('Figura cerrada con Pluma. Puedes arrastrar los manejadores visibles para ajustarla.');
        } else if (drag.mode === 'editHandle' && state.dieline) {
          const path = (state.dieline.bezierPaths || []).find(bp => bp.id === drag.pathId);
          if (path) commitPenPath(path);
        }
        render2FDieline();
        return;
      }
      if (boxSelect) {
        const box = {
          minX: Math.min(boxSelect.startX, boxSelect.curX),
          maxX: Math.max(boxSelect.startX, boxSelect.curX),
          minY: Math.min(boxSelect.startY, boxSelect.curY),
          maxY: Math.max(boxSelect.startY, boxSelect.curY)
        };
        const items = boxSelect.selectedItems || [];
        const mode = boxSelect.mode || 'select';
        boxSelect = null;
        boxSelectCandidate = null;
        if (mode === 'erase') {
          if (items.length > 0 && state.dieline) {
            const next = VectorCAD.eraseInBox(state.dieline, box);
            vectorSelection = null;
            commitVectorEdit(next);
            vectorMessage(`${items.length} línea(s) borrada(s).`);
          }
          render2FDieline();
          return;
        }
        if (mode === 'erase-partial') {
          if (items.length > 0 && state.dieline) {
            const next = VectorCAD.erasePartialInBox(state.dieline, box);
            vectorSelection = null;
            commitVectorEdit(next);
            vectorMessage(`Borrado parcial aplicado sobre ${items.length} línea(s).`);
          }
          render2FDieline();
          return;
        }
        if (items.length > 0) {
          let finalItems = items;
          let finalBox = box;
          if (selectSameColor) {
            const normActive = String(activeStrokeColor || '#009ee3').toLowerCase();
            const hasActiveInBox = items.some(it => getSegmentEffectiveColor(it.s, it.kind) === normActive);
            const targetCol = hasActiveInBox ? normActive : getSegmentEffectiveColor(items[0].s, items[0].kind);
            finalItems = items.filter(it => getSegmentEffectiveColor(it.s, it.kind) === targetCol);
            const built = buildMultiSelectionFromItems(finalItems);
            if (built) finalBox = built.box;
          }
          if (finalItems.length > 0) {
            vectorSelection = { type: 'multi', box: finalBox, items: finalItems };
            vectorRefreshControls();
            vectorMessage(selectSameColor
              ? `${finalItems.length} trazos del mismo color seleccionados. Pulsa G para mover o Supr para borrar.`
              : `${finalItems.length} trazos seleccionados. Pulsa G para mover, R para hendido, Ctrl+G para agrupar o Supr para borrar.`);
          } else {
            vectorSelection = null;
            vectorRefreshControls();
          }
        } else {
          vectorSelection = null;
          vectorRefreshControls();
        }
        render2FDieline();
        return;
      }
      if (boxSelectCandidate) {
        const e = boxSelectCandidate.e;
        boxSelectCandidate = null;
        vectorCanvasClick(e);
        return;
      }
      if (holeDrag) {
        const dx = holeDrag.curX - holeDrag.startX;
        const dy = holeDrag.curY - holeDrag.startY;
        const h = holeDrag.hole;
        holeDrag = null;
        if (Math.hypot(dx, dy) > 1.5) {
          try {
            const model = VectorCAD.moveHole(state.dieline, h, dx, dy);
            vectorSelection = null;
            commitVectorEdit(model);
            vectorMessage(`Agujero desplazado X: ${dx.toFixed(1)} mm, Y: ${dy.toFixed(1)} mm.`);
          } catch (err) {
            vectorMessage(err.message || String(err));
          }
        }
        render2FDieline();
      }
    });
  }

  function reset2DView() {
    state.view2D.zoom = 1;
    state.view2D.panX = 0;
    state.view2D.panY = 0;
    render2FDieline();
  }

  function getCanvasBounds(model = state.dieline) {
    if (!model) return { minX: -250, maxX: 250, minY: -200, maxY: 200, width: 500, height: 400 };
    return model.viewportBounds || model.bounds || { minX: -250, maxX: 250, minY: -200, maxY: 200, width: 500, height: 400 };
  }

  function get2DTransform(canvas, bounds) {
    const rect = canvas.getBoundingClientRect();
    const pixelScale = canvas.width / Math.max(1, rect.width);
    const panel = document.querySelector('.right-floating-container');
    const panelRect = panel?.getBoundingClientRect();
    // Measure the actual overlay, including the user's resized 3D panel.
    const right = panelRect && panelRect.width > 0 && panelRect.left > rect.left && panelRect.left < rect.right && panelRect.top < rect.bottom && panelRect.bottom > rect.top
      ? (panelRect.left - rect.left - 16) * pixelScale : canvas.width;
    const left = (vectorEditing && !state.dieline?.isNewBlankFile) ? Math.min(272 * pixelScale, right * 0.45) : 0;
    const availW = Math.max(1, right - left);
    const availH = Math.max(1, canvas.height);
    const baseScale = 0.75 * Math.min(availW / Math.max(1, bounds.width), availH / Math.max(1, bounds.height));
    const scale = baseScale * state.view2D.zoom;

    const cx = bounds.minX + bounds.width / 2;
    const cy = bounds.minY + bounds.height / 2;

    const offsetX = left + availW / 2 - cx * scale + state.view2D.panX * pixelScale;
    const offsetY = availH / 2 - cy * scale + state.view2D.panY * pixelScale;

    return {
      scale, centerX: left + availW / 2, centerY: availH / 2,
      toScreenX: (x) => x * scale + offsetX,
      toScreenY: (y) => y * scale + offsetY,
      toWorldX: (sx) => (sx - offsetX) / scale,
      toWorldY: (sy) => (sy - offsetY) / scale
    };
  }

  function hitTest2DCanvas(e) {
    if (!state.dieline) return null;
    const canvas = document.getElementById('canvas-2d');
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const sx = (e.clientX - rect.left) * dpr;
    const sy = (e.clientY - rect.top) * dpr;

    const tf = get2DTransform(canvas, getCanvasBounds(state.dieline));
    const wx = tf.toWorldX(sx);
    const wy = tf.toWorldY(sy);

    for (const face of state.dieline.faces) {
      if (DielineEngine.pointInPolygon({ x: wx, y: wy }, face.polygon) && !(face.holes || []).some(h => DielineEngine.pointInPolygon({x:wx,y:wy}, h))) {
        return face;
      }
    }
    return null;
  }

  function drawAutoCadCrosshair(ctx, mx, my, dpr) {
    const arm = 26 * dpr;
    const boxHalf = 3.5 * dpr;
    ctx.save();
    ctx.strokeStyle = 'rgba(226, 234, 244, 0.88)';
    ctx.lineWidth = Math.max(1, 1 * dpr);
    ctx.beginPath();
    // Horizontal arms leaving central pickbox clear
    ctx.moveTo(mx - arm, my);
    ctx.lineTo(mx - boxHalf, my);
    ctx.moveTo(mx + boxHalf, my);
    ctx.lineTo(mx + arm, my);
    // Vertical arms leaving central pickbox clear
    ctx.moveTo(mx, my - arm);
    ctx.lineTo(mx, my - boxHalf);
    ctx.moveTo(mx, my + boxHalf);
    ctx.lineTo(mx, my + arm);
    ctx.stroke();
    // Central AutoCAD pickbox square
    ctx.strokeRect(mx - boxHalf, my - boxHalf, boxHalf * 2, boxHalf * 2);
    ctx.restore();
  }

  // Hardware-accelerated AutoCAD-style crosshair cursor (0 ms OS latency)
  const AUTOCAD_CROSSHAIR_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E%3Cpath d='M16 1v11M16 20v11M1 16h11M20 16h11' stroke='%23e2eaf4' stroke-width='1.2'/%3E%3Crect x='12.5' y='12.5' width='7' height='7' fill='none' stroke='%23e2eaf4' stroke-width='1.2'/%3E%3C/svg%3E") 16 16, crosshair`;

  let render2DRafId = 0;
  let render2DPendingDirtyBase = false;
  let baseLayer2DCanvas = null;
  let baseLayer2DCacheKey = '';
  let baseLayer2DDirty = true;

  function scheduleRender2D(dirtyBase = false) {
    if (dirtyBase) {
      baseLayer2DDirty = true;
      render2DPendingDirtyBase = true;
    }
    if (typeof requestAnimationFrame !== 'function') {
      const full = render2DPendingDirtyBase;
      render2DPendingDirtyBase = false;
      render2FDieline(!full);
      return;
    }
    if (!render2DRafId) {
      render2DRafId = requestAnimationFrame(() => {
        render2DRafId = 0;
        const full = render2DPendingDirtyBase;
        render2DPendingDirtyBase = false;
        render2FDieline(!full);
      });
    }
  }

  function drawCanvasRulers(ctx, tf, dpr) {
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const R = Math.round(22 * dpr);
    if (W <= R || H <= R || !tf || !(tf.scale > 0)) return;

    const niceSteps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
    const targetMajorPx = 56 * dpr;
    let majorStep = niceSteps[niceSteps.length - 1];
    for (const s of niceSteps) {
      if (s * tf.scale >= targetMajorPx) { majorStep = s; break; }
    }
    const subDivs = (majorStep / 10 * tf.scale >= 4.5 * dpr) ? 10 : ((majorStep / 5 * tf.scale >= 4.5 * dpr) ? 5 : 2);
    const subStep = majorStep / subDivs;

    const bg = '#1a2029';
    const cornerBg = '#141920';
    const borderCol = 'rgba(100, 116, 139, 0.55)';
    const minorCol = 'rgba(148, 163, 184, 0.42)';
    const midCol = 'rgba(148, 163, 184, 0.72)';
    const majorCol = 'rgba(203, 213, 225, 0.88)';
    const textCol = '#cbd5e1';
    const fontPx = Math.max(8, Math.round(9 * dpr));

    // ---- 1. REGLA SUPERIOR (Eje X en mm) ----
    ctx.save();
    ctx.beginPath();
    ctx.rect(R, 0, W - R, R);
    ctx.clip();
    ctx.fillStyle = bg;
    ctx.fillRect(R, 0, W - R, R);

    const xMinW = Math.min(tf.toWorldX(R), tf.toWorldX(W));
    const xMaxW = Math.max(tf.toWorldX(R), tf.toWorldX(W));
    const kStartX = Math.floor(xMinW / subStep) - 1;
    const kEndX = Math.ceil(xMaxW / subStep) + 1;

    ctx.lineWidth = Math.max(1, 0.9 * dpr);
    const minorTickTop = R - Math.round(R * 0.28);
    const midTickTop = R - Math.round(R * 0.48);

    // Ticks menores
    ctx.strokeStyle = minorCol;
    ctx.beginPath();
    for (let k = kStartX; k <= kEndX; k++) {
      const rem = ((k % subDivs) + subDivs) % subDivs;
      if (rem === 0 || (subDivs % 2 === 0 && rem === subDivs / 2)) continue;
      const sx = Math.round(tf.toScreenX(k * subStep)) + 0.5;
      if (sx < R || sx > W) continue;
      ctx.moveTo(sx, minorTickTop);
      ctx.lineTo(sx, R);
    }
    ctx.stroke();

    // Ticks medios
    if (subDivs % 2 === 0) {
      ctx.strokeStyle = midCol;
      ctx.beginPath();
      for (let k = kStartX; k <= kEndX; k++) {
        const rem = ((k % subDivs) + subDivs) % subDivs;
        if (rem !== subDivs / 2) continue;
        const sx = Math.round(tf.toScreenX(k * subStep)) + 0.5;
        if (sx < R || sx > W) continue;
        ctx.moveTo(sx, midTickTop);
        ctx.lineTo(sx, R);
      }
      ctx.stroke();
    }

    // Ticks mayores + números
    ctx.strokeStyle = majorCol;
    ctx.fillStyle = textCol;
    ctx.font = `500 ${fontPx}px "Inter", system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.beginPath();
    for (let k = kStartX; k <= kEndX; k++) {
      if (((k % subDivs) + subDivs) % subDivs !== 0) continue;
      const val = Math.round(k * subStep);
      const sx = Math.round(tf.toScreenX(val)) + 0.5;
      if (sx < R - 2 || sx > W) continue;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, R);
      ctx.fillText(String(val), sx + 3 * dpr, Math.round(2 * dpr));
    }
    ctx.stroke();

    ctx.strokeStyle = borderCol;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(R, R - 0.5);
    ctx.lineTo(W, R - 0.5);
    ctx.stroke();
    ctx.restore();

    // ---- 2. REGLA IZQUIERDA (Eje Y en mm) ----
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, R, R, H - R);
    ctx.clip();
    ctx.fillStyle = bg;
    ctx.fillRect(0, R, R, H - R);

    const yMinW = Math.min(tf.toWorldY(R), tf.toWorldY(H));
    const yMaxW = Math.max(tf.toWorldY(R), tf.toWorldY(H));
    const kStartY = Math.floor(yMinW / subStep) - 1;
    const kEndY = Math.ceil(yMaxW / subStep) + 1;

    ctx.lineWidth = Math.max(1, 0.9 * dpr);
    const minorTickLeft = R - Math.round(R * 0.28);
    const midTickLeft = R - Math.round(R * 0.48);

    // Ticks menores
    ctx.strokeStyle = minorCol;
    ctx.beginPath();
    for (let k = kStartY; k <= kEndY; k++) {
      const rem = ((k % subDivs) + subDivs) % subDivs;
      if (rem === 0 || (subDivs % 2 === 0 && rem === subDivs / 2)) continue;
      const sy = Math.round(tf.toScreenY(k * subStep)) + 0.5;
      if (sy < R || sy > H) continue;
      ctx.moveTo(minorTickLeft, sy);
      ctx.lineTo(R, sy);
    }
    ctx.stroke();

    // Ticks medios
    if (subDivs % 2 === 0) {
      ctx.strokeStyle = midCol;
      ctx.beginPath();
      for (let k = kStartY; k <= kEndY; k++) {
        const rem = ((k % subDivs) + subDivs) % subDivs;
        if (rem !== subDivs / 2) continue;
        const sy = Math.round(tf.toScreenY(k * subStep)) + 0.5;
        if (sy < R || sy > H) continue;
        ctx.moveTo(midTickLeft, sy);
        ctx.lineTo(R, sy);
      }
      ctx.stroke();
    }

    // Ticks mayores + números rotados verticalmente
    ctx.strokeStyle = majorCol;
    ctx.beginPath();
    const yLabels = [];
    for (let k = kStartY; k <= kEndY; k++) {
      if (((k % subDivs) + subDivs) % subDivs !== 0) continue;
      const val = Math.round(k * subStep);
      const sy = Math.round(tf.toScreenY(val)) + 0.5;
      if (sy < R - 2 || sy > H) continue;
      ctx.moveTo(0, sy);
      ctx.lineTo(R, sy);
      yLabels.push({ val, sy });
    }
    ctx.stroke();

    ctx.fillStyle = textCol;
    ctx.font = `500 ${fontPx}px "Inter", system-ui, sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    for (const item of yLabels) {
      ctx.save();
      ctx.translate(Math.round(2 * dpr), item.sy + 3 * dpr);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(String(item.val), 0, 0);
      ctx.restore();
    }

    ctx.strokeStyle = borderCol;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(R - 0.5, R);
    ctx.lineTo(R - 0.5, H);
    ctx.stroke();
    ctx.restore();

    // ---- 3. ESQUINA SUPERIOR IZQUIERDA (mm) ----
    ctx.save();
    ctx.fillStyle = cornerBg;
    ctx.fillRect(0, 0, R, R);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(R - 0.5, 0);
    ctx.lineTo(R - 0.5, R - 0.5);
    ctx.lineTo(0, R - 0.5);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 ${Math.max(7, Math.round(7.5 * dpr))}px "Inter", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('mm', R * 0.5, R * 0.52);
    ctx.restore();
  }

  function drawRulerCursorIndicators(ctx, tf, dpr) {
    if (!lastCanvas2DMouse.over || state.view2D.isDragging) return;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const R = Math.round(22 * dpr);
    if (W <= R || H <= R) return;
    const cx = (vectorEditing && vectorPointer?.snapped) ? tf.toScreenX(vectorPointer.x) : lastCanvas2DMouse.screenX;
    const cy = (vectorEditing && vectorPointer?.snapped) ? tf.toScreenY(vectorPointer.y) : lastCanvas2DMouse.screenY;
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = Math.max(1.2, 1.5 * dpr);
    ctx.beginPath();
    if (Number.isFinite(cx) && cx >= R && cx <= W) {
      const sx = Math.round(cx) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, R);
    }
    if (Number.isFinite(cy) && cy >= R && cy <= H) {
      const sy = Math.round(cy) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(R, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawClippedVectorDraft(ctx, tf, dpr) {
    if (!state.dieline) return;
    const R = Math.round(22 * dpr);
    const W = ctx.canvas.width, H = ctx.canvas.height;
    if (typeof ctx.clip === 'function' && W > R && H > R) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(R, R, W - R, H - R);
      ctx.clip();
      drawVectorDraft(ctx, tf, dpr);
      ctx.restore();
    } else {
      drawVectorDraft(ctx, tf, dpr);
    }
  }

  function render2FDieline(dynamicOnly = false) {
    const canvas = document.getElementById('canvas-2d');
    if (!canvas) return;

    const container = canvas.parentElement;
    const dpr = window.devicePixelRatio || 1;
    const w = container?.clientWidth || 0;
    const h = container?.clientHeight || 0;
    if (w === 0 || h === 0) return;

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      baseLayer2DDirty = true;
    }

    const dark = isDarkTheme();
    const screenCtx = canvas.getContext('2d');
    const model = state.dieline || createEmptyNewFileModel();
    const bounds = getCanvasBounds(model);
    const tf = get2DTransform(canvas, bounds);

    const canUseBaseCache = typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof screenCtx.drawImage === 'function';
    const selKey = vectorSelection
      ? `${vectorSelection.type}:${vectorSelection.kind || ''}:${vectorSelection.index ?? ''}:${vectorSelection.id || ''}:${vectorSelection.items?.length || 0}`
      : '';
    const cacheKey = [
      canvas.width, canvas.height, dark ? 1 : 0,
      state.view2D.zoom, state.view2D.panX, state.view2D.panY,
      modelRevision, state.dieline ? 1 : 0,
      state.view2D.showGrid !== false ? 1 : 0,
      state.showBleed ? state.bleedMm : 0,
      state.view2D.showFaces ? 1 : 0,
      state.view2D.showLabels ? 1 : 0,
      state.showAreaLabels !== false ? 1 : 0,
      state.showDimensions ? 1 : 0,
      state.view2D.showCota ? 1 : 0,
      state.dimensionDisplayMode || 'main',
      state.dimensionFontScale || 1,
      state.areaLabelScale || 1,
      state.selectedFaceId ?? '',
      state.hoveredFaceId ?? '',
      state.partHoverFaceId ?? '',
      state.selectedHinges?.size || 0,
      state.foldOrderSteps || 0,
      vectorEditing ? 1 : 0,
      selKey,
      model.cutSegments?.length || 0,
      model.foldSegments?.length || 0,
      model.guides?.length || 0,
      model.regionFills?.length || 0,
      model.hasExplicitBase ? 1 : 0,
      model.hasExplicitSupport ? 1 : 0,
      model.rootFaceId ?? '',
      model.dimensionBaseFaceId ?? ''
    ].join('|');

    if (dynamicOnly && !baseLayer2DDirty && canUseBaseCache && baseLayer2DCanvas && baseLayer2DCacheKey === cacheKey) {
      screenCtx.save();
      screenCtx.clearRect(0, 0, canvas.width, canvas.height);
      screenCtx.drawImage(baseLayer2DCanvas, 0, 0);
      drawClippedVectorDraft(screenCtx, tf, dpr);
      drawRulerCursorIndicators(screenCtx, tf, dpr);
      screenCtx.restore();
      return;
    }

    let ctx = screenCtx;
    if (canUseBaseCache) {
      if (!baseLayer2DCanvas) baseLayer2DCanvas = document.createElement('canvas');
      if (baseLayer2DCanvas.width !== canvas.width || baseLayer2DCanvas.height !== canvas.height) {
        baseLayer2DCanvas.width = canvas.width;
        baseLayer2DCanvas.height = canvas.height;
      }
      ctx = baseLayer2DCanvas.getContext('2d') || screenCtx;
    }

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Fondo estilo AutoCAD (gris pizarra oscuro #212830)
    ctx.fillStyle = '#212830';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Cuadrícula adaptativa estilo AutoCAD (subdivisiones menores y mayores cada 5)
    if (state.view2D.showGrid !== false) {
      const worldMinX = Math.min(tf.toWorldX(0), tf.toWorldX(canvas.width));
      const worldMaxX = Math.max(tf.toWorldX(0), tf.toWorldX(canvas.width));
      const worldMinY = Math.min(tf.toWorldY(0), tf.toWorldY(canvas.height));
      const worldMaxY = Math.max(tf.toWorldY(0), tf.toWorldY(canvas.height));

      const targetMinorPx = 22 * dpr;
      const niceSteps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
      let minorStep = niceSteps[niceSteps.length - 1];
      for (const s of niceSteps) {
        if (s * tf.scale >= targetMinorPx) { minorStep = s; break; }
      }
      const majorStep = minorStep * 5;

      const startX = Math.floor(worldMinX / minorStep) * minorStep;
      const endX = Math.ceil(worldMaxX / minorStep) * minorStep;
      const startY = Math.floor(worldMinY / minorStep) * minorStep;
      const endY = Math.ceil(worldMaxY / minorStep) * minorStep;

      // Líneas menores
      ctx.strokeStyle = 'rgba(148, 168, 192, 0.085)';
      ctx.lineWidth = Math.max(1, 0.8 * dpr);
      ctx.beginPath();
      for (let x = startX; x <= endX; x += minorStep) {
        if (Math.abs(x % majorStep) < 1e-6) continue;
        const sx = Math.round(tf.toScreenX(x)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, canvas.height);
      }
      for (let y = startY; y <= endY; y += minorStep) {
        if (Math.abs(y % majorStep) < 1e-6) continue;
        const sy = Math.round(tf.toScreenY(y)) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(canvas.width, sy);
      }
      ctx.stroke();

      // Líneas mayores (cada 5 celdas)
      ctx.strokeStyle = 'rgba(148, 168, 192, 0.19)';
      ctx.lineWidth = Math.max(1, 1 * dpr);
      ctx.beginPath();
      const majorStartX = Math.floor(worldMinX / majorStep) * majorStep;
      const majorStartY = Math.floor(worldMinY / majorStep) * majorStep;
      for (let x = majorStartX; x <= endX; x += majorStep) {
        if (Math.abs(x) < 1e-6) continue;
        const sx = Math.round(tf.toScreenX(x)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, canvas.height);
      }
      for (let y = majorStartY; y <= endY; y += majorStep) {
        if (Math.abs(y) < 1e-6) continue;
        const sy = Math.round(tf.toScreenY(y)) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(canvas.width, sy);
      }
      ctx.stroke();

      // Eje Y vertical verde (X = 0) y eje X horizontal rojo tenue (Y = 0) estilo AutoCAD
      const ox = Math.round(tf.toScreenX(0)) + 0.5;
      const oy = Math.round(tf.toScreenY(0)) + 0.5;
      ctx.lineWidth = Math.max(1, 1 * dpr);
      ctx.strokeStyle = 'rgba(56, 176, 92, 0.52)';
      ctx.beginPath();
      ctx.moveTo(ox, 0);
      ctx.lineTo(ox, canvas.height);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(216, 78, 78, 0.42)';
      ctx.beginPath();
      ctx.moveTo(0, oy);
      ctx.lineTo(canvas.width, oy);
      ctx.stroke();

      // Icono UCS en el origen (0, 0) como en AutoCAD
      const axisLen = 28 * dpr;
      const ucsHalf = 3.5 * dpr;
      ctx.save();
      ctx.strokeStyle = 'rgba(210, 222, 236, 0.72)';
      ctx.fillStyle = 'rgba(210, 222, 236, 0.78)';
      ctx.lineWidth = Math.max(1, 1 * dpr);
      ctx.strokeRect(ox - ucsHalf, oy - ucsHalf, ucsHalf * 2, ucsHalf * 2);
      ctx.beginPath();
      ctx.moveTo(ox, oy - ucsHalf);
      ctx.lineTo(ox, oy - axisLen);
      ctx.moveTo(ox + ucsHalf, oy);
      ctx.lineTo(ox + axisLen, oy);
      ctx.stroke();
      ctx.font = `600 ${Math.round(9.5 * dpr)}px "Inter", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('Y', ox, oy - axisLen - 3 * dpr);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('X', ox + axisLen + 4 * dpr, oy);
      ctx.restore();
    }

    // Líneas guía infinitas (color tenue: horizontal, vertical o con ángulo)
    if (Array.isArray(model.guides) && model.guides.length > 0) {
      const diag = Math.hypot(canvas.width, canvas.height) + 200;
      ctx.save();
      for (const g of model.guides) {
        const isSelGuide = vectorSelection?.type === 'guide' && vectorSelection.id === g.id;
        ctx.strokeStyle = isSelGuide ? 'rgba(56, 189, 248, 0.85)' : 'rgba(148, 197, 255, 0.34)';
        ctx.lineWidth = (isSelGuide ? 1.8 : 1) * dpr;
        ctx.setLineDash([8 * dpr, 6 * dpr]);
        ctx.beginPath();
        if (g.orientation === 'h') {
          const sy = tf.toScreenY(g.pos);
          ctx.moveTo(0, sy);
          ctx.lineTo(canvas.width, sy);
        } else if (g.orientation === 'v') {
          const sx = tf.toScreenX(g.pos);
          ctx.moveTo(sx, 0);
          ctx.lineTo(sx, canvas.height);
        } else {
          const rad = (Number(g.angleDeg) || 0) * Math.PI / 180;
          const dx = Math.cos(rad);
          const dy = -Math.sin(rad);
          const sx = tf.toScreenX(Number(g.x) || 0);
          const sy = tf.toScreenY(Number(g.y) || 0);
          ctx.moveTo(sx - dx * diag, sy - dy * diag);
          ctx.lineTo(sx + dx * diag, sy + dy * diag);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    if (!state.dieline) {
      drawCanvasRulers(ctx, tf, dpr);
      ctx.restore();
      if (canUseBaseCache && ctx !== screenCtx && baseLayer2DCanvas) {
        baseLayer2DCacheKey = cacheKey;
        baseLayer2DDirty = false;
        screenCtx.clearRect(0, 0, canvas.width, canvas.height);
        screenCtx.drawImage(baseLayer2DCanvas, 0, 0);
      }
      drawRulerCursorIndicators(screenCtx, tf, dpr);
      return;
    }

    // 0. Dibujar contorno verde de SANGRADO (BLEED #22c55e)
    if (state.showBleed) {
      const bleeds = DielineEngine.getOrBuildBleedSegments(model, state.bleedMm);
      if (bleeds.length > 0) {
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = Math.max(1.2, 1.4 * dpr);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (const seg of bleeds) {
          ctx.moveTo(tf.toScreenX(seg.x1), tf.toScreenY(seg.y1));
          ctx.lineTo(tf.toScreenX(seg.x2), tf.toScreenY(seg.y2));
        }
        ctx.stroke();
      }
    }

    // 0b. Rellenos de color creados por el usuario con la herramienta Fill (visibles también en archivo-nuevo)
    if (Array.isArray(model.regionFills) && model.regionFills.length > 0) {
      ctx.save();
      for (const fill of model.regionFills) {
        if (!Array.isArray(fill.polygon) || fill.polygon.length < 3) continue;
        ctx.beginPath();
        fill.polygon.forEach((p, idx) => {
          const sx = tf.toScreenX(p.x), sy = tf.toScreenY(p.y);
          if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        for (const hole of (fill.holes || [])) {
          if (!Array.isArray(hole) || hole.length < 3) continue;
          hole.forEach((p, idx) => {
            const sx = tf.toScreenX(p.x), sy = tf.toScreenY(p.y);
            if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
          });
          ctx.closePath();
        }
        ctx.globalAlpha = Number.isFinite(fill.opacity) ? fill.opacity : 0.8;
        ctx.fillStyle = fill.color || '#38bdf8';
        ctx.fill('evenodd');
      }
      ctx.restore();
    }

    // 1. Rellenar caras detectadas del troquel (en archivo-nuevo se muestran en cuanto el usuario elige base o apoyo)
    const showFaceOverlay = state.view2D.showFaces && (!model.isNewBlankFile || model.hasExplicitBase || model.hasExplicitSupport);
    if (showFaceOverlay) {
      const dimBaseFaceId = (model.isNewBlankFile && !model.hasExplicitBase) ? null : (model.dimensionBaseFaceId ?? model.rootFaceId);
      const supportFaceId = (model.isNewBlankFile && !model.hasExplicitSupport) ? null : model.rootFaceId;
      for (const face of model.faces) {
        const isSelected = (Array.isArray(state.selectedFaceIds) && state.selectedFaceIds.some(id => String(id) === String(face.id))) || face.id === state.selectedFaceId;
        const isDimBase = face.id === dimBaseFaceId;
        const isSupport = face.id === supportFaceId;

        ctx.beginPath();
        face.polygon.forEach((p, idx) => {
          const sx = tf.toScreenX(p.x);
          const sy = tf.toScreenY(p.y);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();

        for (const hole of (face.holes || [])) {
          hole.forEach((p, idx) => {
            const sx = tf.toScreenX(p.x), sy = tf.toScreenY(p.y);
            if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
          });
          ctx.closePath();
        }

        if (face.id === state.partHoverFaceId) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.45)'; // Resaltado azul celeste intenso de la pestaña Parts
        } else if (isDimBase && isSupport) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.24)'; // Base (azul suave) + Apoyo (borde rojo suave)
        } else if (isSupport) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.22)'; // Apoyo 3D (rojo suave)
        } else if (isDimBase) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.24)'; // Base de cotas (azul suave)
        } else if (isSelected) {
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        } else if (face.role === 'BODY') {
          ctx.fillStyle = 'rgba(198, 156, 109, 0.16)';
        } else if (face.role === 'GLUE_FLAP') {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
        } else {
          ctx.fillStyle = 'rgba(198, 156, 109, 0.10)';
        }
        ctx.fill('evenodd');

        // Si la misma cara es Base (azul) y Apoyo (rojo), pintamos un contorno interior rojo suave
        if (isDimBase && isSupport) {
          ctx.save();
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
          ctx.lineWidth = Math.max(2, 2.2 * dpr);
          ctx.setLineDash([6 * dpr, 4 * dpr]);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    drawArtwork2D(ctx, tf, model);

    // Individual cut colors batched by strokeStyle (1 GPU stroke per color instead of per segment)
    ctx.lineWidth = dpr; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const cutBatches = new Map();
    const selCutIdx = (vectorEditing && vectorSelection?.type === 'line' && vectorSelection.kind !== 'fold') ? vectorSelection.index : -1;
    for (let index = 0; index < model.cutSegments.length; index++) {
      const seg = model.cutSegments[index];
      const col = index === selCutIdx ? '#00567e' : (seg.strokeColor || '#009ee3');
      let batch = cutBatches.get(col);
      if (!batch) { batch = []; cutBatches.set(col, batch); }
      batch.push(seg);
    }
    for (const [col, segs] of cutBatches.entries()) {
      ctx.strokeStyle = col;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        ctx.moveTo(tf.toScreenX(seg.x1), tf.toScreenY(seg.y1));
        ctx.lineTo(tf.toScreenX(seg.x2), tf.toScreenY(seg.y2));
      }
      ctx.stroke();
    }
    if (vectorEditing && vectorSelection?.type === 'hole') {
      const hole = model.faces[vectorSelection.face]?.holes?.[vectorSelection.index];
      if (hole) { ctx.beginPath(); hole.forEach((p,i)=>i?ctx.lineTo(tf.toScreenX(p.x),tf.toScreenY(p.y)):ctx.moveTo(tf.toScreenX(p.x),tf.toScreenY(p.y))); ctx.closePath(); ctx.strokeStyle='#00567e'; ctx.lineWidth=3*dpr; ctx.stroke(); }
    }

    // Fold segments batched by strokeStyle (with selected hinges drawn separately)
    const foldBatches = new Map();
    const hasSelectedHinges = Boolean(state.selectedHinges?.size && model.hinges?.length);
    const selFoldIdx = (vectorEditing && vectorSelection?.type === 'line' && vectorSelection.kind === 'fold') ? vectorSelection.index : -1;
    for (let index = 0; index < model.foldSegments.length; index++) {
      const seg = model.foldSegments[index];
      let isSelectedHinge = false;
      if (hasSelectedHinges) {
        const mid = { x: (seg.x1 + seg.x2) / 2, y: (seg.y1 + seg.y2) / 2 };
        isSelectedHinge = model.hinges.some(h => state.selectedHinges.has(h.id) && distPointToSegment(mid, h.p1, h.p2) < 2.5);
      }
      if (isSelectedHinge) {
        ctx.save();
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 4 * dpr;
        ctx.beginPath();
        ctx.moveTo(tf.toScreenX(seg.x1), tf.toScreenY(seg.y1));
        ctx.lineTo(tf.toScreenX(seg.x2), tf.toScreenY(seg.y2));
        ctx.stroke();
        ctx.lineWidth = 2 * dpr;
        ctx.strokeStyle = '#d97706';
        ctx.stroke();
        ctx.restore();
        continue;
      }
      const col = index === selFoldIdx ? '#99002e' : (seg.strokeColor || '#e5007d');
      let batch = foldBatches.get(col);
      if (!batch) { batch = []; foldBatches.set(col, batch); }
      batch.push(seg);
    }
    ctx.lineWidth = dpr;
    for (const [col, segs] of foldBatches.entries()) {
      ctx.strokeStyle = col;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        ctx.moveTo(tf.toScreenX(seg.x1), tf.toScreenY(seg.y1));
        ctx.lineTo(tf.toScreenX(seg.x2), tf.toScreenY(seg.y2));
      }
      ctx.stroke();
    }

    if (state.selectedHinges?.size && model.hinges) {
      for (const h of model.hinges) {
        if (!state.selectedHinges.has(h.id)) continue;
        ctx.save();
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 6 * dpr;
        ctx.beginPath();
        ctx.moveTo(tf.toScreenX(h.p1.x), tf.toScreenY(h.p1.y));
        ctx.lineTo(tf.toScreenX(h.p2.x), tf.toScreenY(h.p2.y));
        ctx.stroke();
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 2.5 * dpr;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. Dibujar Flechas y Cotas (L, W, H) - Regidas por el switch de 3 estados (Ocultas, Principales, Todas)
    const dimMode = state.dimensionDisplayMode || 'main';
    if (state.showDimensions && state.view2D.showCota && dimMode !== 'none') {
      const showAutoDims = !model.isNewBlankFile || Boolean(model.hasExplicitBase);
      if (showAutoDims) {
        if (dimMode === 'all' && (!model.outsideArrowData || !model.outsideArrowData.length)) {
          model.outsideArrowData = DielineEngine.generateOutsideArrowData(model);
        }
        if (!model.sizeArrowData || !model.sizeArrowData.length) {
          model.sizeArrowData = DielineEngine.generateSizeArrowData(model);
        }
      }
      let arrowList = [];
      if (!showAutoDims) {
        arrowList = (model.sizeArrowData || []).filter(sa => sa.isUserCreated);
      } else if (dimMode === 'main') {
        arrowList = (model.sizeArrowData || []).filter(sa => ['L', 'W', 'H'].includes(sa.lineName) || sa.isMain || sa.isUserCreated);
      } else if (dimMode === 'all') {
        const seen = new Set();
        const combined = [];
        for (const a of (model.outsideArrowData || [])) {
          combined.push(a);
          if (a.lineName) seen.add(a.lineName);
        }
        for (const a of (model.sizeArrowData || [])) {
          if (!a.lineName || !seen.has(a.lineName)) combined.push(a);
        }
        arrowList = combined;
      }

      if (arrowList.length > 0) {
        for (const sa of arrowList) {
          if (!sa.p1 || !sa.p2) continue;
          const isSelectedDim = (vectorSelection?.type === 'dimension' && (vectorSelection.arrow === sa || vectorSelection.arrow?.id === sa.id));
          ctx.save();
          ctx.strokeStyle = isSelectedDim ? '#00e5ff' : '#0077ff';
          ctx.fillStyle = isSelectedDim ? '#00e5ff' : '#0077ff';
          ctx.lineWidth = (isSelectedDim ? 2.4 : 1.2) * dpr;
          if (isSelectedDim) {
            ctx.shadowColor = 'rgba(0, 229, 255, 0.7)';
            ctx.shadowBlur = 8 * dpr;
          }

          const sx1 = tf.toScreenX(sa.p1.x);
          const sy1 = tf.toScreenY(sa.p1.y);
          const sx2 = tf.toScreenX(sa.p2.x);
          const sy2 = tf.toScreenY(sa.p2.y);

          // Línea principal de cota
          ctx.beginPath();
          ctx.moveTo(sx1, sy1);
          ctx.lineTo(sx2, sy2);
          ctx.stroke();

          // Puntas de flecha
          const ang = Math.atan2(sy2 - sy1, sx2 - sx1);
          const len = Math.hypot(sx2 - sx1, sy2 - sy1);
          const headLen = Math.min(6 * dpr, len * 0.25);
          if (len > 10 * dpr) {
            const drawHead = (hx, hy, a) => {
              ctx.beginPath();
              ctx.moveTo(hx, hy);
              ctx.lineTo(hx - headLen * Math.cos(a - Math.PI / 6), hy - headLen * Math.sin(a - Math.PI / 6));
              ctx.lineTo(hx - headLen * Math.cos(a + Math.PI / 6), hy - headLen * Math.sin(a + Math.PI / 6));
              ctx.closePath();
              ctx.fill();
            };
            drawHead(sx1, sy1, ang + Math.PI);
            drawHead(sx2, sy2, ang);
          }

          if (isSelectedDim) {
            ctx.shadowBlur = 0;
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#00e5ff';
            ctx.lineWidth = 2 * dpr;
            ctx.beginPath(); ctx.arc(sx1, sy1, 4 * dpr, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
            ctx.beginPath(); ctx.arc(sx2, sy2, 4 * dpr, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
          }

          // Texto de medida (mm)
          const mx = (sx1 + sx2) * 0.5;
          const my = (sy1 + sy2) * 0.5;
          const valNum = DielineEngine.measureDimensionArrow(sa);
          const prefix = (['L', 'W', 'H'].includes(sa.lineName)) ? `${sa.lineName}=` : '';
          const valDisp = `${prefix}${valNum.toFixed(1)} mm`;

          const dimScale = state.dimensionLabelScale || 1;
          ctx.font = `600 ${Math.round(10.5 * dimScale * dpr)}px "Inter", system-ui, sans-serif`;
          const tw = ctx.measureText(valDisp).width;
          const padX = 3 * dimScale * dpr;
          const boxH = 14 * dimScale * dpr;
          ctx.fillStyle = isSelectedDim
            ? (dark ? '#0c4a6e' : '#f0fdff')
            : (dark ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.94)');
          ctx.fillRect(mx - tw * 0.5 - padX, my - boxH * 0.5, tw + padX * 2, boxH);
          ctx.strokeStyle = isSelectedDim ? '#00cce5' : (dark ? '#38bdf8' : '#0284c7');
          ctx.lineWidth = (isSelectedDim ? 1.4 : 0.8) * dpr;
          ctx.strokeRect(mx - tw * 0.5 - padX, my - boxH * 0.5, tw + padX * 2, boxH);
          ctx.fillStyle = isSelectedDim ? (dark ? '#67e8f9' : '#0891b2') : (dark ? '#7dd3fc' : '#0284c7');
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(valDisp, mx, my);
          ctx.restore();
        }
      }
    }

    // 6. Etiquetas de cada cara (en archivo-nuevo aparecen al elegir base o apoyo)
    if (state.view2D.showLabels && state.showAreaLabels !== false && (!model.isNewBlankFile || model.hasExplicitBase || model.hasExplicitSupport)) {
      for (const face of model.faces) {
        const sx = tf.toScreenX(face.centroid.x);
        const sy = tf.toScreenY(face.centroid.y);
        const screenW = face.bounds.width * tf.scale;
        const screenH = face.bounds.height * tf.scale;

        if (screenW < 28 * dpr && screenH < 28 * dpr) continue;

        ctx.save();
        ctx.translate(sx, sy);
        if (face.bounds.height > face.bounds.width * 2.2) {
          ctx.rotate(-Math.PI / 2);
        }

        const areaScale = state.areaLabelScale || 1;
        ctx.font = `600 ${Math.round(9.5 * areaScale * dpr)}px "Inter", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const isSelectedLabel = (Array.isArray(state.selectedFaceIds) && state.selectedFaceIds.some(id => String(id) === String(face.id))) || face.id === state.selectedFaceId;
        ctx.fillStyle = isSelectedLabel ? '#38bdf8' : '#cbd5e1';
        const shortName = face.label.replace('Superior', 'Sup.').replace('Inferior', 'Inf.');
        ctx.fillText(shortName, 0, -6 * areaScale * dpr);
        ctx.restore();
      }
    }

    // 6b. Badges de orden de plegado personalizado (1, 2, 3...)
    if (state.foldOrderSteps > 0 && state.customFoldOrder) {
      for (const face of model.faces) {
        const stepNum = state.customFoldOrder[face.id];
        if (!stepNum) continue;
        const sx = tf.toScreenX(face.centroid.x);
        const sy = tf.toScreenY(face.centroid.y) + 12 * dpr;
        const r = 10 * dpr;
        ctx.save();
        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.round(11 * dpr)}px "Inter", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(stepNum), sx, sy + 0.5 * dpr);
        ctx.restore();
      }
    }

    // 7. Reglas CAD en milímetros (superior e izquierda) en la capa base cacheada
    drawCanvasRulers(ctx, tf, dpr);

    ctx.restore();

    if (canUseBaseCache && ctx !== screenCtx && baseLayer2DCanvas) {
      baseLayer2DCacheKey = cacheKey;
      baseLayer2DDirty = false;
      screenCtx.save();
      screenCtx.clearRect(0, 0, canvas.width, canvas.height);
      screenCtx.drawImage(baseLayer2DCanvas, 0, 0);
      drawClippedVectorDraft(screenCtx, tf, dpr);
      drawRulerCursorIndicators(screenCtx, tf, dpr);
      screenCtx.restore();
    } else {
      screenCtx.save();
      drawClippedVectorDraft(screenCtx, tf, dpr);
      drawRulerCursorIndicators(screenCtx, tf, dpr);
      screenCtx.restore();
    }
  }

  // ============================================================================
  // INTERACCIÓN 3D (RAYCASTING Y SELECCIÓN SINCRONIZADA 2D <-> 3D)
  // ============================================================================
  function get3DHitFace(event) {
    if (!renderer || !dielineRootGroup) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const meshes = [];
    for (const item of faceMeshMap.values()) {
      meshes.push(item.mesh);
    }

    const intersects = raycaster.intersectObjects(meshes, false);
    if (intersects.length > 0) {
      return intersects[0].object.userData.face;
    }
    return null;
  }

  function get3DHitHinge(event) {
    if (!renderer || !camera || !dielineRootGroup || !pivotMap.size) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const clickY = event.clientY - rect.top;
    dielineRootGroup.updateMatrixWorld(true);

    const p1w = new THREE.Vector3();
    const p2w = new THREE.Vector3();
    let bestHinge = null;
    let bestDistPx = 24;

    for (const data of pivotMap.values()) {
      if (!data.faceHolder || !data.p1Local || !data.p2Local) continue;
      p1w.copy(data.p1Local).applyMatrix4(data.faceHolder.matrixWorld).project(camera);
      p2w.copy(data.p2Local).applyMatrix4(data.faceHolder.matrixWorld).project(camera);
      if (p1w.z > 1 && p2w.z > 1) continue;

      const s1 = { x: (p1w.x * 0.5 + 0.5) * rect.width, y: (-p1w.y * 0.5 + 0.5) * rect.height };
      const s2 = { x: (p2w.x * 0.5 + 0.5) * rect.width, y: (-p2w.y * 0.5 + 0.5) * rect.height };
      const d = distPointToSegment({ x: clickX, y: clickY }, s1, s2);
      if (d < bestDistPx) {
        bestDistPx = d;
        bestHinge = data.hinge;
      }
    }
    return bestHinge;
  }

  let pointerDownPos = { x: 0, y: 0 };

  function on3DPointerMove(e) {
    if (state.hingeSelectionMode) {
      const h = get3DHitHinge(e);
      renderer.domElement.style.cursor = h ? 'pointer' : 'crosshair';
      return;
    }
    const face = get3DHitFace(e);
    const fid = face ? face.id : null;
    if (fid !== state.hoveredFaceId) {
      state.hoveredFaceId = fid;
      renderer.domElement.style.cursor = state.activeFoldOrderStep
        ? (fid !== null ? 'crosshair' : 'grab')
        : (fid !== null ? 'pointer' : 'grab');
      updateSelectionHighlight();
      render2FDieline();
    }
  }

  function on3DPointerDown(e) {
    pointerDownPos = { x: e.clientX, y: e.clientY };
    const onUp = (upEvt) => {
      window.removeEventListener('pointerup', onUp);
      const dist = Math.hypot(upEvt.clientX - pointerDownPos.x, upEvt.clientY - pointerDownPos.y);
      if (dist < 5) {
        if (state.hingeSelectionMode) {
          const hitHinge = get3DHitHinge(upEvt);
          if (hitHinge) {
            if (state.selectedHinges.has(hitHinge.id)) {
              state.selectedHinges.delete(hitHinge.id);
            } else {
              state.selectedHinges.add(hitHinge.id);
            }
            updateHingeSelectionUI();
            updateSelectionHighlight();
            render2FDieline();
            return;
          }
        }
        if (state.activeFoldOrderStep) {
          const face = get3DHitFace(upEvt);
          if (face) {
            toggleFaceInActiveFoldStep(face.id);
            return;
          }
        }
        const face = get3DHitFace(upEvt);
        if (face) {
          selectFace(face.id, upEvt.shiftKey);
        }
      }
    };
    window.addEventListener('pointerup', onUp);
  }

  function selectFace(faceId, additive = false) {
    if (state.selectingChamferFlaps && state.draftPart?.partKey === 'chamfer') {
      const model = state.parametricDieline;
      const face = model?.faces.find(f => String(f.id) === String(faceId));
      if (!DielineEngine.isChamferFlap(model, face)) return;
      const ids = [...(state.draftPart.targetFaceIds || [])];
      const index = ids.findIndex(id => String(id) === String(faceId));
      if (index < 0) ids.push(faceId); else ids.splice(index, 1);
      state.draftPart.targetFaceIds = ids;
      state.draftPart.targetFaceId = ids[0] ?? null;
      state.selectedFaceIds = [...ids]; state.selectedFaceId = ids[0] ?? null;
      applyCurrentPartVariation(false);
      openPartOptions('chamfer');
      updateSelectionHighlight();
      return;
    }
    if (additive && faceId !== null && faceId !== undefined) {
      const current = Array.isArray(state.selectedFaceIds) && state.selectedFaceIds.length
        ? [...state.selectedFaceIds]
        : (state.selectedFaceId !== null && state.selectedFaceId !== undefined ? [state.selectedFaceId] : []);
      const idx = current.findIndex(id => String(id) === String(faceId));
      if (idx >= 0) {
        if (current.length > 1) current.splice(idx, 1);
      } else {
        current.push(faceId);
      }
      state.selectedFaceIds = current;
      state.selectedFaceId = current[current.length - 1] ?? faceId;
    } else {
      state.selectedFaceId = faceId;
      state.selectedFaceIds = (faceId !== null && faceId !== undefined) ? [faceId] : [];
    }
    updateSelectionHighlight();
    render2FDieline();

    if (!state.dieline) return;
    const face = state.dieline.faces.find(f => f.id === faceId);
    const selBox = document.getElementById('selected-face-info');
    if (face && selBox) {
      selBox.innerHTML = `
        <div class="sel-face-title">${face.label} <span class="badge-id">#${face.id}</span></div>
        <div class="sel-face-grid">
          <div><span>Dimensiones:</span> <strong>${face.bounds.width.toFixed(2)} × ${face.bounds.height.toFixed(2)} mm</strong></div>
          <div><span>Cartón:</span> <strong>${state.boardCode} · ${String(state.caliper).replace('.',',')} mm</strong></div>
          <div><span>Eje rotación:</span> <strong>Centro del espesor (z = 0.00 mm)</strong></div>
        </div>
      `;
    }
  }

  function updateSelectionHighlight() {
    mark3DDirty();
    for (const [fid, item] of faceMeshMap.entries()) {
      const inActiveFoldStep = Boolean(state.activeFoldOrderStep && state.customFoldOrder?.[fid] === state.activeFoldOrderStep);
      item.cutOutline.visible = state.showCutLines3D || inActiveFoldStep || (state.selectingChamferFlaps && state.selectedFaceIds.includes(fid));
    }
    for (const [hingeId, data] of pivotMap.entries()) {
      if (data.hingeHighlightMesh) {
        data.hingeHighlightMesh.visible = Boolean(state.selectedHinges?.has(hingeId));
      }
    }
  }

  // ============================================================================
  // CÁMARA Y PRESETS DE VISTA 3D
  // ============================================================================
  function fitCameraToModel(instant = false, preserveDirection = false) {
    mark3DDirty();
    if (!dielineRootGroup || !camera || !controls) return;
    dielineRootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(dielineRootGroup);
    if (box.isEmpty()) return;

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);

    const halfVerticalFov = THREE.MathUtils.degToRad(camera.fov) * 0.5;
    const halfHorizontalFov = Math.atan(Math.tan(halfVerticalFov) * camera.aspect);
    const radius = Math.max(size.length() * 0.5, 60);
    const dist = radius / Math.sin(Math.min(halfVerticalFov, halfHorizontalFov)) * 1.18;
    const rawDir = preserveDirection ? camera.position.clone().sub(controls.target) : null;
    const direction = (rawDir && rawDir.lengthSq() > 1e-6)
      ? rawDir.normalize()
      : new THREE.Vector3(0.78, 0.62, 0.85).normalize();

    if (Number.isFinite(controls.maxDistance) && dist * 3 > controls.maxDistance) {
      controls.maxDistance = dist * 3;
    }
    if (Number.isFinite(camera.far) && dist * 4 > camera.far) {
      camera.far = dist * 4;
      camera.updateProjectionMatrix?.();
    }

    controls.target.copy(center);
    if (instant) {
      camera.position.copy(center).addScaledVector(direction, dist);
    }
    controls.update();
  }

  function setCameraPreset(preset) {
    if (!dielineRootGroup) return;
    dielineRootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(dielineRootGroup);
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const d = Math.max(size.x, size.y, size.z, 150) * 1.75;

    controls.target.copy(center);
    switch (preset) {
      case 'iso':
        camera.position.set(center.x + d * 0.75, center.y + d * 0.6, center.z + d * 0.82);
        break;
      case 'front':
        camera.position.set(center.x, center.y + d * 0.1, center.z + d * 1.15);
        break;
      case 'top':
        camera.position.set(center.x, center.y + d * 1.25, center.z + 0.01);
        break;
      case 'side':
        camera.position.set(center.x + d * 1.15, center.y + d * 0.1, center.z);
        break;
      case 'edge':
        // Acercar cámara a una línea de hendido y canto para ver el chafado por ambas caras y la onda del cartón
        camera.position.set(box.max.x + 32, box.max.y + 28, box.max.z + 42);
        controls.target.set(box.max.x - 18, box.max.y - 12, box.max.z - 18);
        break;
    }
    controls.update();
  }

  // ============================================================================
  // CONTROLES DE LA INTERFAZ DE USUARIO (UI)
  // ============================================================================
  /**
   * Vincula un deslizador (<input type="range">) con su caja numérica (<input type="number">)
   * permitiendo:
   *  1. Arrastrar la bolita del slider
   *  2. Introducir la cifra con el teclado numérico
   *  3. Subir/bajar el valor con la ruleta del ratón (wheel) teniendo el foco o el cursor encima del valor o del slider
   */
  function bindSliderAndNumeric(sliderEl, numEl, min, max, step, decimals, onChange) {
    const clampRound = (val) => {
      if (isNaN(val)) return min;
      const clamped = Math.max(min, Math.min(max, val));
      return Number(clamped.toFixed(decimals));
    };

    if (sliderEl) {
      sliderEl.addEventListener('input', (e) => {
        const v = clampRound(parseFloat(e.target.value));
        if (numEl) numEl.value = v;
        onChange(v);
      });

      sliderEl.addEventListener('wheel', (e) => {
        e.preventDefault();
        const mult = e.shiftKey ? 5 : 1;
        const dir = e.deltaY < 0 ? 1 : -1;
        const cur = parseFloat(sliderEl.value) || 0;
        const next = clampRound(cur + dir * step * mult);
        sliderEl.value = next;
        if (numEl) numEl.value = next;
        onChange(next);
      }, { passive: false });
    }

    if (numEl) {
      const applyFromNum = () => {
        const raw = parseFloat(numEl.value);
        if (isNaN(raw)) return;
        const v = clampRound(raw);
        if (sliderEl) sliderEl.value = v;
        onChange(v);
      };

      numEl.addEventListener('input', applyFromNum);
      numEl.addEventListener('change', () => {
        const v = clampRound(parseFloat(numEl.value));
        numEl.value = v;
        if (sliderEl) sliderEl.value = v;
        onChange(v);
      });

      const wheelTarget = numEl.closest('.num-input-wrap') || numEl;
      wheelTarget.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const mult = e.shiftKey ? 5 : 1;
        const dir = e.deltaY < 0 ? 1 : -1;
        const cur = parseFloat(numEl.value);
        const base = isNaN(cur) ? (sliderEl ? parseFloat(sliderEl.value) : min) : cur;
        const next = clampRound(base + dir * step * mult);
        numEl.value = next;
        if (sliderEl) sliderEl.value = next;
        onChange(next);
      }, { passive: false });
    }
  }

  function initUIControls() {
    // 1. Selector de Pestañas del Drawer Lateral (Rail de Iconos: Dielines, Basic, Details, Parts, Info, More)
    const railTabs = document.querySelectorAll('.rail-tab-btn');
    const drawerViews = {
      dielines: document.getElementById('drawer-tab-dielines'),
      projects: document.getElementById('drawer-tab-projects'),
      basic: document.getElementById('drawer-tab-basic'),
      details: document.getElementById('drawer-tab-details'),
      parts: document.getElementById('drawer-tab-parts'),
      info: document.getElementById('drawer-tab-info'),
      more: document.getElementById('drawer-tab-more'),
      cotas: document.getElementById('drawer-tab-cotas')
    };

    railTabs.forEach(btn => {
      btn.addEventListener('click', () => {
        const tabKey = btn.getAttribute('data-drawer-tab');
        if (tabKey !== 'parts') finishPartEditing();
        state.activeTab = tabKey;
        railTabs.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        Object.keys(drawerViews).forEach(k => {
          if (drawerViews[k]) {
            drawerViews[k].classList.toggle('hidden', k !== tabKey);
          }
        });

        // Al cambiar a Details, regenerar parámetros avanzados y forzar redibujo de cotas 2D detalladas
        if (tabKey === 'details') {
          renderDetailsTabUI();
        } else if (tabKey === 'projects') {
          renderProjects();
        } else if (tabKey === 'dielines') {
          renderDrawerCatalogList();
        } else if (tabKey === 'more') {
          renderFoldOrderUI();
          updateHingeSelectionUI();
        }
        render2FDieline();
      });
    });

    // 3. Inputs de Largo, Ancho y Alto (Basic Tab)
    const lInput = document.getElementById('input-length');
    const wInput = document.getElementById('input-width');
    const hInput = document.getElementById('input-height');

    const handleDimChange = (commitFormula = false) => {
      const readDim = (inp, fallback) => {
        if (!inp) return fallback;
        const raw = String(inp.value ?? '').trim();
        if (!commitFormula && /[+\-*/×÷(]\s*$/.test(raw)) return fallback;
        const v = parseMathValue(raw);
        if (Number.isFinite(v) && v > 0) {
          if (commitFormula && /[+\-*/×÷()]/.test(raw)) inp.value = +v.toFixed(2);
          return v;
        }
        return fallback;
      };
      const nl = readDim(lInput, state.paramL);
      const nw = readDim(wInput, state.paramW);
      const nh = readDim(hInput, state.paramH);
      applyParametricResizeRealTime(nl, nw, nh);
    };

    [lInput, wInput, hInput].forEach(inp => {
      if (!inp) return;
      inp.addEventListener('input', () => handleDimChange(false));
      inp.addEventListener('change', () => handleDimChange(true));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleDimChange(true);
          inp.blur();
        }
      });
      inp.addEventListener('wheel', (e) => {
        e.preventDefault();
        const dir = e.deltaY < 0 ? 1 : -1;
        const cur = parseMathValue(inp.value);
        const base = Number.isFinite(cur) ? cur : 0;
        const step = 1.0;
        inp.value = +(base + dir * step).toFixed(2);
        handleDimChange(true);
      }, { passive: false });
    });

    // Botones diana 🎯 para seleccionar directamente el área que define Largo, Ancho o Alto
    ['l', 'w', 'h'].forEach(k => {
      const code = k.toUpperCase();
      const btn = document.getElementById('btn-pick-dim-' + k);
      if (btn) {
        btn.onclick = () => {
          if (state.pickingDimensionArea === code) {
            state.pickingDimensionArea = null;
            btn.classList.remove('active-target');
            const c2d = document.getElementById('canvas-2d');
            if (c2d && c2d.style) c2d.style.cursor = 'default';
            vectorMessage('Selección de área cancelada.');
          } else {
            ['l', 'w', 'h'].forEach(other => {
              document.getElementById('btn-pick-dim-' + other)?.classList.remove('active-target');
            });
            state.pickingDimensionArea = code;
            btn.classList.add('active-target');
            const c2d = document.getElementById('canvas-2d');
            if (c2d && c2d.style) c2d.style.cursor = 'crosshair';
            vectorMessage(`Pincha sobre el área del troquel para acotar ${code === 'L' ? 'el Largo (L)' : code === 'W' ? 'el Ancho (W)' : 'el Alto (H)'}.`);
          }
        };
      }
    });

    // Switch de 3 estados de visualización de cotas (Ocultas, Principales, Todas)
    const dimSwitch = document.getElementById('dimension-mode-switch');
    if (dimSwitch) {
      dimSwitch.querySelectorAll('.seg-btn-3').forEach(btn => {
        btn.onclick = () => {
          dimSwitch.querySelectorAll('.seg-btn-3').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          state.dimensionDisplayMode = btn.dataset.mode;
          render2FDieline();
        };
      });
    }

    // Toggle para mostrar u ocultar nombres de áreas
    const btnToggleAreas = document.getElementById('btn-toggle-area-names');
    if (btnToggleAreas) {
      btnToggleAreas.onclick = () => {
        state.showAreaLabels = !state.showAreaLabels;
        btnToggleAreas.classList.toggle('active', state.showAreaLabels);
        render2FDieline();
      };
    }

    // Sliders de tamaño de cotas y nombres de áreas en el canvas
    const sliderDimSize = document.getElementById('slider-dimension-size');
    if (sliderDimSize) {
      sliderDimSize.value = String(state.dimensionLabelScale || 1);
      sliderDimSize.oninput = (e) => {
        const val = parseFloat(e.target.value);
        if (Number.isFinite(val)) {
          state.dimensionLabelScale = val;
          render2FDieline();
        }
      };
    }

    const sliderAreaSize = document.getElementById('slider-area-name-size');
    if (sliderAreaSize) {
      sliderAreaSize.value = String(state.areaLabelScale || 1);
      sliderAreaSize.oninput = (e) => {
        const val = parseFloat(e.target.value);
        if (Number.isFinite(val)) {
          state.areaLabelScale = val;
          render2FDieline();
        }
      };
    }

    // 4. Selector de Material (ArtiosCAD DB)
    const matSelect = document.getElementById('select-material');
    if (matSelect && window.DielineEngine) {
      matSelect.innerHTML = '';
      for (const b of MATERIAL_FINISHES) {
        const opt = document.createElement('option');
        opt.value = b.id;
        opt.textContent = b.name;
        if (b.id === state.boardId) opt.selected = true;
        matSelect.appendChild(opt);
      }
      matSelect.addEventListener('change', (e) => {
        const chosen = MATERIAL_FINISHES.find(b => b.id === e.target.value);
        if (chosen) {
          state.boardId = chosen.id;
          state.flute = chosen.flute;
          applyParametricResizeRealTime(state.paramL, state.paramW, state.paramH);
        }
      });
    }

    // 7. Parts Tab: variación de partes estructurales (Screenshot 3)
    const partCards = document.querySelectorAll('.part-card');
    partCards.forEach(card => {
      const partKey = card.getAttribute('data-part-key');
      card.addEventListener('click', () => {
        const prevDraft = state.draftPart;
        const targetFaceId = partKey === 'standard' ? null : getEffectivePartTargetFaceId();
        // Si había una pieza en edición en otra área y el usuario cambió de área y pulsó otra tarjeta,
        // la confirmamos primero para no perderla.
        if (partKey !== 'standard' && prevDraft) {
          finishPartEditing();
        }
        document.getElementById('part-options-dialog')?.close();
        partCards.forEach(c => c.classList.remove('active'));
        card.classList.add('active');
        state.activePart = partKey;
        state.partTargetFaceId = targetFaceId;
        recordUndoState();

        if (partKey === 'standard') {
          state.appliedParts = [];
          state.draftPart = null;
          applyCurrentPartVariation(false);
          return;
        }

        const committedBase = rebuildModelWithParts(state.parametricDieline, false);
        const targetFaceIds = partKey === 'chamfer' ? getEffectivePartTargetFaceIds().filter(id => DielineEngine.isChamferFlap(committedBase, committedBase.faces.find(f => String(f.id) === String(id)))) : (targetFaceId !== null ? [targetFaceId] : []);
        const savedParams = state.partParams[partKey] || {};
        const settings = DielineEngine.getPartVariationSettings
          ? DielineEngine.getPartVariationSettings(committedBase, partKey, { ...savedParams, targetFaceId, targetFaceIds })
          : { params: { ...savedParams } };
        const op = { partKey, targetFaceId: partKey === 'chamfer' ? (targetFaceIds[0] ?? null) : targetFaceId, targetFaceIds, params: { ...settings.params } };
        if (partKey === 'double_flaps' && DielineEngine.getB1DoubleFlapsData) {
          op.side = DielineEngine.getB1DoubleFlapsData(committedBase, targetFaceId)?.side || null;
        }

        if (partKey === 'tear_strip') {
          state.appliedParts.push(op);
          state.draftPart = null;
          applyCurrentPartVariation(false);
          return;
        }

        state.draftPart = op;
        applyCurrentPartVariation(false);
        if (typeof markModelModified === 'function') markModelModified();
        if (['handle', 'thumb_notch', 'tab_lock', 'side_locks', 'double_flaps', 'auto_bottom', 'copy_lid', 'windows', 'chamfer'].includes(partKey)) {
          openPartOptions(partKey);
        }
      });

      card.addEventListener('mouseenter', () => {
        if (state.dieline) {
          if (partKey === 'side_locks') {
            const data = DielineEngine.getSideLocksData ? DielineEngine.getSideLocksData(state.dieline) : null;
            if (data) {
              state.partHoverFaceId = data.hl.id;
              render2FDieline();
            }
          } else {
            const targetId = getEffectivePartTargetFaceId();
            const face = (targetId !== null && state.dieline.faces.find(f => String(f.id) === String(targetId)))
              || (DielineEngine.findPrimaryLidFlapFace ? DielineEngine.findPrimaryLidFlapFace(state.dieline) : null);
            if (face) {
              state.partHoverFaceId = face.id;
              render2FDieline();
            }
          }
        }
      });

      card.addEventListener('mouseleave', () => {
        state.partHoverFaceId = null;
        render2FDieline();
      });
    });

    // 8. Botones de Formato de Exportación (AI, PDF, DXF, SVG, GLB, PNG)
    const formatBtns = document.querySelectorAll('.format-btn');
    formatBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        formatBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.selectedExportFormat = btn.getAttribute('data-export-format');
        const dlBtnLabel = document.getElementById('label-download-btn');
        if (dlBtnLabel) {
          dlBtnLabel.textContent = `Descargar ${state.selectedExportFormat.toUpperCase()}`;
        }
      });

      // Doble clic descarga directamente el formato
      btn.addEventListener('dblclick', () => {
        downloadSelectedDielineFormat(btn.getAttribute('data-export-format'));
      });
    });

    const mainDlBtn = document.getElementById('btn-download-dieline-main');
    if (mainDlBtn) {
      mainDlBtn.addEventListener('click', () => {
        downloadSelectedDielineFormat(state.selectedExportFormat);
      });
    }

    // 9. Floating Toolbar 2D (Selección, Mano/Pan, Zoom, Cotas, Bleed, Cuadrícula)
    const toolSelect = document.getElementById('tool-select');
    const toolPan = document.getElementById('tool-pan');
    const toolZoomIn = document.getElementById('tool-zoom-in');
    const toolZoomOut = document.getElementById('tool-zoom-out');
    const toolFit = document.getElementById('tool-fit-view');
    const toolDims = document.getElementById('tool-toggle-dims');
    const toolBleed = document.getElementById('tool-toggle-bleed');
    const toolGrid = document.getElementById('tool-toggle-grid');

    if (toolSelect) {
      toolSelect.addEventListener('click', () => {
        state.toolMode = 'select';
        toolSelect.classList.add('active');
        if (toolPan) toolPan.classList.remove('active');
      });
    }
    if (toolPan) {
      toolPan.addEventListener('click', () => {
        state.toolMode = 'pan';
        toolPan.classList.add('active');
        if (toolSelect) toolSelect.classList.remove('active');
      });
    }
    if (toolZoomIn) toolZoomIn.addEventListener('click', () => {
      zoom2D(1.25);
    });
    if (toolZoomOut) toolZoomOut.addEventListener('click', () => {
      zoom2D(1/1.25);
    });
    if (toolFit) toolFit.addEventListener('click', reset2DView);

    if (toolDims) {
      toolDims.addEventListener('click', () => {
        state.showDimensions = !state.showDimensions;
        toolDims.classList.toggle('active', state.showDimensions);
        render2FDieline();
      });
    }
    if (toolBleed) {
      toolBleed.addEventListener('click', () => {
        state.showBleed = !state.showBleed;
        toolBleed.classList.toggle('active', state.showBleed);
        render2FDieline();
      });
    }
    if (toolGrid) {
      toolGrid.addEventListener('click', () => {
        state.view2D.showGrid = state.view2D.showGrid === undefined ? false : !state.view2D.showGrid;
        toolGrid.classList.toggle('active', state.view2D.showGrid !== false);
        render2FDieline();
      });
    }

    // 10. Floating 3D Card (Expand/PiP + Slider Open-Close)
    const expand3dBtn = document.getElementById('btn-expand-3d');
    const preview3dCard = document.getElementById('preview-3d-card');
    if (expand3dBtn && preview3dCard) {
      expand3dBtn.addEventListener('click', () => {
        preview3dCard.classList.toggle('expanded');
        setTimeout(onWindowResize, 60);
      });
    }

    const resize3dHandle = document.getElementById('resize-3d-handle');
    if (resize3dHandle && preview3dCard) {
      const floatingPanel = preview3dCard.parentElement;
      const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
      let drag = null;
      resize3dHandle.addEventListener('pointerdown', e => {
        if (e.button !== 0 || preview3dCard.classList.contains('expanded')) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = preview3dCard.getBoundingClientRect();
        drag = {x: e.clientX, y: e.clientY, width: rect.width, height: rect.height};
        resize3dHandle.setPointerCapture(e.pointerId);
      });
      resize3dHandle.addEventListener('pointermove', e => {
        if (!drag) return;
        // The card is anchored at the right, so drag left to widen it.
        floatingPanel.style.width = `${clamp(drag.width + drag.x - e.clientX, 340, Math.max(340, window.innerWidth - 420))}px`;
        preview3dCard.style.height = `${clamp(drag.height + e.clientY - drag.y, 280, Math.max(280, window.innerHeight - 120))}px`;
      });
      const stopResize = () => { drag = null; };
      resize3dHandle.addEventListener('pointerup', stopResize);
      resize3dHandle.addEventListener('pointercancel', stopResize);
      resize3dHandle.addEventListener('lostpointercapture', stopResize);
      resize3dHandle.addEventListener('keydown', e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const rect = preview3dCard.getBoundingClientRect();
        floatingPanel.style.width = `${clamp(rect.width + (e.key === 'ArrowLeft' ? 20 : e.key === 'ArrowRight' ? -20 : 0), 340, Math.max(340, window.innerWidth - 420))}px`;
        preview3dCard.style.height = `${clamp(rect.height + (e.key === 'ArrowDown' ? 20 : e.key === 'ArrowUp' ? -20 : 0), 280, Math.max(280, window.innerHeight - 120))}px`;
      });
      if (window.ResizeObserver) new ResizeObserver(onWindowResize).observe(preview3dCard);
    }

    const masterSlider = document.getElementById('master-fold-slider');
    if (masterSlider) {
      masterSlider.addEventListener('input', (e) => {
        state.isPlaying = false;
        updatePlayButtonUI();
        setMasterFold(parseFloat(e.target.value) / 100);
      });
    }

    const pipPlayBtn = document.getElementById('btn-play-fold');
    if (pipPlayBtn) {
      pipPlayBtn.addEventListener('click', () => {
        state.isPlaying = !state.isPlaying;
        if (state.isPlaying && state.masterFold >= 0.99) state.playDirection = -1;
        else if (state.isPlaying && state.masterFold <= 0.01) state.playDirection = 1;
        updatePlayButtonUI();
      });
    }

    // 11. Opciones de More Tab y Archivos
    const svgInput = document.getElementById('svg-file-input');
    if (svgInput) {
      svgInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
          const reader = new FileReader();
          reader.onload = (ev) => {
            if (/\.dxf$/i.test(file.name)) openDxfImport(ev.target.result, file.name);
            else loadSVGString(ev.target.result, file.name, true);
            updateHeaderOpenFileInfo(file.name, file.webkitRelativePath || file.name);
          };
          reader.readAsText(file);
          e.target.value = '';
        }
      });
    }

    const artInput = document.getElementById('artwork-file-input');
    if (artInput) {
      artInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) applyCustomArtworkFile(file);
        e.target.value = '';
      });
    }

    const clearArtBtn = document.getElementById('btn-clear-artwork');
    if (clearArtBtn) {
      clearArtBtn.addEventListener('click', () => {
        clearArtwork();
        rebuild3DMesh();
        render2FDieline();
      });
    }

    document.getElementById('btn-art-settings')?.addEventListener('click', openArtworkOptions);
    initUserLibraryUI();
    document.getElementById('project-save').onclick=saveCurrentProject;
    document.getElementById('btn-create-blend')?.addEventListener('click',createBlendScene);
    setupClientPublishing();
    initVectorEditor();
    initNumericInputWheelControls();

    document.getElementById('btn-set-base')?.addEventListener('click', () => {
      setBaseFace(state.selectedFaceId);
    });

    document.getElementById('tool-pick-base')?.addEventListener('click', () => {
      const next = !state.pickingBaseMode;
      resetPickModes();
      state.pickingBaseMode = next;
      if (state.pickingBaseMode) {
        state.activeFoldOrderStep = null;
        renderFoldOrderUI();
      }
      const pickBaseBtn = document.getElementById('tool-pick-base');
      if (pickBaseBtn) {
        pickBaseBtn.classList.toggle('active', state.pickingBaseMode);
        const span = pickBaseBtn.querySelector('span');
        if (span) span.textContent = state.pickingBaseMode ? 'Pincha en la base...' : 'Elegir base';
      }
      const c2d = document.getElementById('canvas-2d');
      if (c2d) c2d.style.cursor = state.pickingBaseMode ? 'crosshair' : '';
    });

    document.getElementById('tool-pick-support')?.addEventListener('click', () => {
      const next = !state.pickingSupportMode;
      resetPickModes();
      state.pickingSupportMode = next;
      if (state.pickingSupportMode) {
        state.activeFoldOrderStep = null;
        renderFoldOrderUI();
      }
      const pickSupportBtn = document.getElementById('tool-pick-support');
      if (pickSupportBtn) {
        pickSupportBtn.classList.toggle('active', state.pickingSupportMode);
        const span = pickSupportBtn.querySelector('span');
        if (span) span.textContent = state.pickingSupportMode ? 'Pincha en el apoyo...' : 'Seleccionar apoyo';
      }
      const c2d = document.getElementById('canvas-2d');
      if (c2d) c2d.style.cursor = state.pickingSupportMode ? 'crosshair' : '';
    });

    document.getElementById('btn-start-fold-order')?.addEventListener('click', startFoldOrderFlow);
    document.getElementById('btn-next-fold-step')?.addEventListener('click', advanceNextFoldStep);
    document.getElementById('btn-finish-fold-order')?.addEventListener('click', finishFoldOrderFlow);
    document.getElementById('btn-reset-fold-order')?.addEventListener('click', resetFoldOrder);
    document.getElementById('btn-rotate-dieline')?.addEventListener('click', rotateWholeDieline90);
    document.getElementById('btn-b1-retranqueos')?.addEventListener('click', () => {
      const menu = document.getElementById('b1-retranqueos-menu');
      const btn = document.getElementById('btn-b1-retranqueos');
      if (!menu || !btn) return;
      const open = menu.classList.toggle('hidden') === false;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.querySelectorAll('.btn-b1-retranqueo-opt').forEach(optBtn => {
      optBtn.addEventListener('click', () => {
        const val = Number(optBtn.dataset.retranqueo);
        if (Number.isFinite(val)) applyB1RetranqueoOption(val);
      });
    });
    document.getElementById('btn-b1-retranqueo-done')?.addEventListener('click', () => {
      const menu = document.getElementById('b1-retranqueos-menu');
      const btn = document.getElementById('btn-b1-retranqueos');
      menu?.classList?.add?.('hidden');
      if (typeof btn?.setAttribute === 'function') btn.setAttribute('aria-expanded', 'false');
    });
    initArtworkControls();

    const bindCheck = (id, prop, callback) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.checked = state[prop];
      el.addEventListener('change', (e) => {
        state[prop] = e.target.checked;
        if (callback) callback();
      });
    };
    bindCheck('chk-wireframe', 'showWireframe', () => rebuild3DMesh());
    bindCheck('chk-crease-3d', 'showCreaseLines3D', () => {
      for (const item of faceMeshMap.values()) item.creaseLines.visible = state.showCreaseLines3D;
      mark3DDirty();
    });
    bindCheck('chk-cut-3d', 'showCutLines3D', () => updateSelectionHighlight());
    bindCheck('chk-grid-3d', 'showGrid', () => {
      if (gridHelper) gridHelper.visible = state.showGrid;
    });

    document.getElementById('fold-sequence-mode')?.addEventListener('change', e => { state.foldSequenceMode = e.target.value; setMasterFold(state.masterFold); });
    const crushInput = document.getElementById('input-crush-depth');
    if (crushInput) crushInput.addEventListener('change', () => {
      state.crushDepthRatio = Math.max(0, Math.min(0.9, Number(crushInput.value) / 100));
      crushInput.value = Math.round(state.crushDepthRatio * 100);
      rebuild3DMesh();
      setMasterFold(state.masterFold);
    });
    document.getElementById('btn-switch-studio-view')?.addEventListener('click', () => document.getElementById('btn-expand-3d')?.click());
    document.getElementById('btn-toggle-main-menu')?.addEventListener('click', () => {
      document.body.classList.toggle('drawer-collapsed');
      requestAnimationFrame(onWindowResize);
    });
    if (window.ResizeObserver) new ResizeObserver(() => onWindowResize()).observe(document.querySelector('.canvas-2d-viewport'));

    // Dropdowns de Cabecera (Abrir / Guardar) y Control de Hendidos en pestaña Más
    initHeaderDropdowns();
    initHingeMoreControls();

    // 13. Inicializar catálogo de dielines dentro de la pestaña Dielines
    initDrawerCatalogUI();

    // 14. Inicializar pantalla inicial (canvas vacío), modales de inicio y selector de temas
    initStartupAndThemeUI();
  }

  // ============================================================================
  // TEMAS (MODO OSCURO + THEME CIMPACK) Y PANTALLA INICIAL (CAJA B1 / MIS MODELOS)
  // ============================================================================
  const THEME_STORAGE_KEY = 'troqueles-vicente-theme-v1';
  let themeToastTimer = null;
  let myModelsModalObserver = null;
  let myModelsModalBoardFilter = 'ALL';
  let myModelsModalSearch = '';

  function isDarkTheme() {
    if (state.theme === 'dark') return true;
    return typeof document !== 'undefined' && document.documentElement?.getAttribute?.('data-theme') === 'dark';
  }

  function showThemeToast(message) {
    const toast = document.getElementById('app-theme-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(themeToastTimer);
    themeToastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 2800);
  }

  function readThemeCssVar(varName, fallback) {
    try {
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && document?.documentElement) {
        const val = window.getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
        if (val) return val;
      }
    } catch {}
    return fallback;
  }

  function updateHeaderActiveModelUI() {
    const wrap = document.getElementById('header-active-model');
    const nameEl = document.getElementById('header-active-model-name');
    const modEl = document.getElementById('header-active-model-modified');
    if (!wrap || !nameEl) return;
    const name = String(state.activeModelDisplayName || '').trim();
    if (!name || !state.dieline) {
      wrap.classList?.add?.('hidden');
      nameEl.textContent = '';
      modEl?.classList?.add?.('hidden');
      return;
    }
    nameEl.textContent = name;
    wrap.classList?.remove?.('hidden');
    if (modEl?.classList) {
      if (typeof modEl.classList.toggle === 'function') modEl.classList.toggle('hidden', !state.isModelModified);
      else if (!state.isModelModified) modEl.classList.add?.('hidden');
      else modEl.classList.remove?.('hidden');
    }
  }

  function setHeaderActiveModel(name, modified = false) {
    state.activeModelDisplayName = String(name || '').trim();
    state.isModelModified = Boolean(modified);
    updateHeaderActiveModelUI();
  }

  function markModelModified() {
    if (!state.dieline || !state.activeModelDisplayName) return;
    if (state.isModelModified) return;
    state.isModelModified = true;
    updateHeaderActiveModelUI();
  }

  function update3DGridTheme(dark = isDarkTheme()) {
    mark3DDirty();
    if (!scene || typeof THREE === 'undefined' || !THREE.GridHelper) return;
    if (gridHelper) {
      scene.remove(gridHelper);
      gridHelper.geometry?.dispose?.();
      if (Array.isArray(gridHelper.material)) gridHelper.material.forEach(m => m?.dispose?.());
      else gridHelper.material?.dispose?.();
    }
    const centerCss = readThemeCssVar('--grid-3d-center', dark ? '#1e2a3d' : '#c4ceda');
    const lineCss = readThemeCssVar('--grid-3d-line', dark ? '#151f2e' : '#d6dde6');
    const opacityVal = Number(readThemeCssVar('--grid-3d-opacity', dark ? '0.65' : '0.78'));
    const centerColor = new THREE.Color(centerCss);
    const gridColor = new THREE.Color(lineCss);
    gridHelper = new THREE.GridHelper(1000, 50, centerColor, gridColor);
    gridHelper.position.y = -0.2;
    const mats = Array.isArray(gridHelper.material) ? gridHelper.material : [gridHelper.material];
    for (const mat of mats) {
      if (!mat) continue;
      mat.transparent = true;
      mat.opacity = Number.isFinite(opacityVal) ? opacityVal : (dark ? 0.65 : 0.78);
    }
    gridHelper.visible = state.showGrid !== false;
    scene.add(gridHelper);
  }

  function applyAppTheme(theme, persist = true) {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    state.theme = normalized;
    if (typeof document !== 'undefined' && document.documentElement) {
      if (normalized === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    }
    const darkBtn = document.getElementById('btn-theme-dark');
    if (darkBtn) {
      const isDark = normalized === 'dark';
      darkBtn.setAttribute('aria-pressed', String(isDark));
      darkBtn.title = isDark ? 'Activar modo claro' : 'Activar modo oscuro';
    }
    if (persist) {
      try { window.localStorage?.setItem(THEME_STORAGE_KEY, normalized); } catch {}
    }
    if (scene && scene.background && typeof scene.background.set === 'function') {
      const bgCss = readThemeCssVar('--scene-3d-bg', normalized === 'dark' ? '#0d131d' : '#f1f3f6');
      scene.background.set(bgCss === '#0d131d' ? 0x0d131d : (bgCss === '#f1f3f6' ? 0xf1f3f6 : bgCss));
    }
    update3DGridTheme(normalized === 'dark');
    render2FDieline();
  }

  function createEmptyNewFileModel() {
    const initialBounds = { minX: -250, maxX: 250, minY: -200, maxY: 200, width: 500, height: 400 };
    return {
      isNewBlankFile: true,
      cutSegments: [],
      cutSegmentsMm: [],
      foldSegments: [],
      foldSegmentsMm: [],
      guides: [],
      bezierPaths: [],
      regionFills: [],
      bleedSegments: [],
      bleedSegmentsMm: [],
      faces: [],
      hinges: [],
      rootFaceId: null,
      sizeArrowData: [],
      outsideArrowData: [],
      bounds: { ...initialBounds },
      viewportBounds: { ...initialBounds },
      blankWidthMm: initialBounds.width,
      blankHeightMm: initialBounds.height,
      totalCutLengthMm: 0,
      totalFoldLengthMm: 0,
      totalAreaMm2: 0,
      vector3DStale: true
    };
  }

  function startNewBlankFile() {
    state.dieline = createEmptyNewFileModel();
    state.baseDieline = null;
    state.parametricDieline = null;
    state.svgText = '';
    state.fileName = 'archivo-nuevo';
    state.activeFefcoEntry = null;
    setHeaderActiveModel('archivo-nuevo', false);
    vectorEditing = true;
    vectorSelection = null;
    vectorDraft = null;
    vectorTool = 'select';
    updateEmptyCanvasStartUI();
    render2FDieline();
  }

  function hasUnsavedChanges() {
    if (!state.dieline) return false;
    if (state.isModelModified) return true;
    if (state.dieline.isNewBlankFile) {
      const segCount = (state.dieline.cutSegments?.length || 0) + (state.dieline.foldSegments?.length || 0) + (state.dieline.guides?.length || 0);
      return segCount > 0;
    }
    return false;
  }

  function confirmUnsavedChanges(onProceed) {
    if (!hasUnsavedChanges()) {
      onProceed();
      return;
    }
    const dlg = document.getElementById('unsaved-changes-dialog');
    const msgEl = document.getElementById('unsaved-changes-message');
    const btnCancel = document.getElementById('unsaved-changes-cancel');
    const btnDiscard = document.getElementById('unsaved-changes-discard');
    const btnSave = document.getElementById('unsaved-changes-save');
    const displayName = state.activeModelDisplayName || 'archivo-nuevo';
    if (!dlg || typeof dlg.showModal !== 'function') {
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (window.confirm(`Hay cambios sin guardar en "${displayName}". ¿Quieres descartarlos y continuar?`)) {
          state.isModelModified = false;
          updateHeaderActiveModelUI();
          onProceed();
        }
      } else {
        onProceed();
      }
      return;
    }
    if (msgEl) {
      msgEl.textContent = `Has dibujado o modificado "${displayName}". ¿Quieres guardarlo antes de continuar?`;
    }
    const cleanup = () => {
      if (btnCancel) btnCancel.onclick = null;
      if (btnDiscard) btnDiscard.onclick = null;
      if (btnSave) btnSave.onclick = null;
    };
    if (btnCancel) {
      btnCancel.onclick = () => {
        cleanup();
        dlg.close?.();
      };
    }
    if (btnDiscard) {
      btnDiscard.onclick = () => {
        cleanup();
        state.isModelModified = false;
        updateHeaderActiveModelUI();
        dlg.close?.();
        onProceed();
      };
    }
    if (btnSave) {
      btnSave.onclick = async () => {
        cleanup();
        dlg.close?.();
        try {
          if (typeof downloadSelectedDielineFormat === 'function') {
            await downloadSelectedDielineFormat('svg');
          }
          state.isModelModified = false;
          updateHeaderActiveModelUI();
        } catch (err) {
          console.error('Error al guardar:', err);
        }
        onProceed();
      };
    }
    dlg.showModal();
  }

  function updateEmptyCanvasStartUI() {
    const startOverlay = document.getElementById('empty-canvas-start');
    if (!startOverlay) return;
    startOverlay.classList.toggle('hidden', Boolean(state.dieline));
  }

  function toggleVicenteFocusMode(forceState = null) {
    const body = typeof document !== 'undefined' ? document.body : null;
    const btn = document.getElementById('btn-vicente-mode');
    if (!body) return false;
    const next = forceState === null
      ? !body.classList.contains('vicente-focus-mode')
      : Boolean(forceState);
    body.classList.toggle('vicente-focus-mode', next);
    if (btn) {
      btn.classList?.toggle?.('active', next);
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-pressed', String(next));
    }
    if (typeof onWindowResize === 'function') onWindowResize();
    render2FDieline();
    return next;
  }

  function resetAppToInitialState() {
    toggleVicenteFocusMode(false);
    modelRevision++;
    resizeRevision++;
    clearTimeout(livePacdoraTimer);

    // Limpiar estado del troquel y selección e iniciar archivo-nuevo listo para dibujar
    state.dieline = createEmptyNewFileModel();
    state.baseDieline = null;
    state.parametricDieline = null;
    state.svgText = '';
    state.fileName = 'archivo-nuevo';
    state.activeFefcoEntry = null;
    setHeaderActiveModel('archivo-nuevo', false);
    state.canAddToLibrary = false;
    state.selectedFaceId = null;
    state.selectedFaceIds = [];
    state.hoveredFaceId = null;
    state.pickingDimensionArea = null;
    state.pickingBase = false;
    state.pickingSupport = false;
    state.toolMode = 'select';
    state.openParamsValues = {};
    state.symmetryLinks = {};
    state.activePart = 'standard';
    state.partParams = {};
    state.appliedParts = [];
    state.draftPart = null;
    state.selectingChamferFlaps = false;
    state.partTargetFaceId = null;
    state.hingeAngles = {};
    state.customHingeTargetAngles = {};
    if (state.selectedHinges && typeof state.selectedHinges.clear === 'function') state.selectedHinges.clear();
    state.foldOrderSteps = 0;
    state.activeFoldOrderStep = null;
    state.customFoldOrder = {};
    state.customFoldOrderCleared = false;
    state.masterFold = 0.75;
    state.isPlayingFold = false;
    state.boardCode = 'C1';
    state.caliper = 1.5;
    state.paramL = 315;
    state.paramW = 202;
    state.paramH = 62;
    state.dimensionDisplayMode = 'main';
    state.showAreaLabels = true;
    state.dimensionLabelScale = 1;
    state.areaLabelScale = 1;
    if (state.view2D) {
      state.view2D.zoom = 1;
      state.view2D.panX = 0;
      state.view2D.panY = 0;
      state.view2D.isDragging = false;
    }

    // Limpiar editor de vectores e historial (listo para dibujar en archivo-nuevo)
    vectorEditing = true;
    vectorTool = 'select';
    lastUsedVectorTool = null;
    vectorSelection = null;
    lastSelectedAnchor = null;
    vectorDraft = null;
    vectorHistory = [];
    vectorRedo = [];
    if (typeof resetVectorToolInputs === 'function') resetVectorToolInputs();
    if (typeof setVectorTool === 'function') setVectorTool('select');
    const toolModal = document.getElementById('vector-tool-modal');
    if (toolModal) toolModal.hidden = true;
    const vecSel = document.getElementById('vector-selection');
    if (vecSel) vecSel.textContent = 'Sin selección';

    // Limpiar imagen / arte exterior
    if (typeof clearArtwork === 'function') clearArtwork();

    // Vaciar escena 3D
    if (rootBoxGroup) {
      while (rootBoxGroup.children.length > 0) {
        const child = rootBoxGroup.children[0];
        rootBoxGroup.remove(child);
        const materials = new Set();
        child.traverse?.(obj => {
          if (obj.geometry) obj.geometry.dispose?.();
          if (obj.material) for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) if (mat) materials.add(mat);
        });
        for (const mat of materials) mat.dispose?.();
      }
    }
    if (bboxHelperGroup) {
      while (bboxHelperGroup.children.length > 0) bboxHelperGroup.remove(bboxHelperGroup.children[0]);
    }
    dielineRootGroup = null;
    pivotMap.clear();
    faceMeshMap.clear();
    if (camera && controls) {
      camera.position.set(360, 290, 420);
      controls.target.set(0, 45, 0);
      controls.update();
    }

    // Restablecer controles de la interfaz al estado inicial
    ['part-options-dialog', 'new-b1-dialog', 'my-models-modal', 'art-options-dialog', 'add-library-dialog', 'publish-client-dialog', 'cad-import-dialog'].forEach(id => {
      const dlg = document.getElementById(id);
      if (dlg?.open && typeof dlg.close === 'function') dlg.close();
    });
    document.getElementById('header-open-file-info')?.classList?.add?.('hidden');
    const hName = document.getElementById('header-file-name');
    const hPath = document.getElementById('header-file-path');
    if (hName) hName.textContent = '';
    if (hPath) hPath.textContent = '';
    document.getElementById('btn-add-library')?.classList?.add?.('hidden');

    const syncStatus = document.getElementById('param-sync-status');
    if (syncStatus) syncStatus.textContent = 'Sin troquel cargado';
    const inpL = document.getElementById('input-length');
    const inpW = document.getElementById('input-width');
    const inpH = document.getElementById('input-height');
    if (inpL) inpL.value = '315';
    if (inpW) inpW.value = '202';
    if (inpH) inpH.value = '62';

    const foldSlider = document.getElementById('master-fold-slider');
    if (foldSlider) foldSlider.value = '75';
    const dimSwitch = document.getElementById('dimension-mode-switch');
    dimSwitch?.querySelectorAll?.('.seg-btn-3')?.forEach(b => b.classList.toggle('active', b.dataset?.mode === 'main'));
    document.getElementById('btn-toggle-area-names')?.classList?.add?.('active');
    const dimSize = document.getElementById('slider-dimension-size');
    const areaSize = document.getElementById('slider-area-name-size');
    if (dimSize) dimSize.value = '1';
    if (areaSize) areaSize.value = '1';

    ['l', 'w', 'h'].forEach(k => document.getElementById('btn-pick-dim-' + k)?.classList?.remove?.('active-target'));
    document.getElementById('tool-pick-base')?.classList?.remove?.('active');
    document.getElementById('tool-pick-support')?.classList?.remove?.('active');
    document.querySelectorAll('.part-card').forEach(card => card.classList.toggle('active', card.dataset?.partKey === 'standard'));
    document.querySelectorAll('.rail-tab-btn').forEach(btn => btn.classList.toggle('active', btn.getAttribute('data-drawer-tab') === 'basic'));
    document.querySelectorAll('.drawer-tab-view').forEach(view => view.classList.toggle('hidden', view.id !== 'drawer-tab-basic'));
    state.activeTab = 'basic';

    if (typeof updateB1RetranqueosUI === 'function') updateB1RetranqueosUI(null);
    if (typeof renderFoldOrderUI === 'function') renderFoldOrderUI();
    updateEmptyCanvasStartUI();
    render2FDieline();
  }

  function findDefaultB1ModelEntry() {
    const allUser = Array.isArray(userLibraryModels) && userLibraryModels.length
      ? userLibraryModels
      : (Array.isArray(window.BUNDLED_USER_MODELS) ? UserLibrary.normalize(window.BUNDLED_USER_MODELS) : []);
    const sinRetranqueos = allUser.find(m => /caja-b1-americana-sin-retranqueos/i.test(String(m.name || '').trim()) || (/b1/i.test(String(m.name || '')) && /sin[- ]?retranqueos/i.test(String(m.name || ''))));
    if (sinRetranqueos) return sinRetranqueos;
    return allUser.find(m => /\bb1\b/i.test(String(m.name || ''))) || null;
  }

  async function startNewB1Box() {
    try { await userLibraryReady; } catch {}
    const b1Entry = findDefaultB1ModelEntry();
    if (b1Entry) {
      await loadFefcoModel(b1Entry, true);
    } else if (window.ARTIOS_DEFAULT_SVG) {
      loadSVGString(window.ARTIOS_DEFAULT_SVG, 'b1 caja americana.svg', true);
    }
    // En Nueva Caja B1 la base por defecto siempre es 'Cara Cuerpo 3'
    const baseFace3 = state.baseDieline?.faces?.find(f => /^cara\s+cuerpo\s+3$/i.test(String(f.label || '').trim()));
    if (baseFace3 && typeof DielineEngine?.setDimensionBaseFace === 'function') {
      const withBase3 = DielineEngine.setDimensionBaseFace(state.baseDieline, baseFace3.id);
      applyNewDielineModel(withBase3, state.fileName || 'caja-b1-americana-sin-retranqueos', true, state.canAddToLibrary);
    }
    openNewB1DimensionsModal();
  }

  function syncNewB1ModalInputsFromState() {
    const lEl = document.getElementById('new-b1-length');
    const wEl = document.getElementById('new-b1-width');
    const hEl = document.getElementById('new-b1-height');
    if (lEl) lEl.value = String(+Number(state.paramL || 300).toFixed(2));
    if (wEl) wEl.value = String(+Number(state.paramW || 200).toFixed(2));
    if (hEl) hEl.value = String(+Number(state.paramH || 150).toFixed(2));
  }

  function openNewB1DimensionsModal() {
    const dialog = document.getElementById('new-b1-dialog');
    if (!dialog) return;
    syncNewB1ModalInputsFromState();
    const status = document.getElementById('new-b1-status');
    if (status) status.textContent = '';
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    const lEl = document.getElementById('new-b1-length');
    if (lEl) {
      lEl.focus?.();
      lEl.select?.();
    }
  }

  function applyNewB1DimensionsFromModal(closeOnSuccess = false) {
    const lEl = document.getElementById('new-b1-length');
    const wEl = document.getElementById('new-b1-width');
    const hEl = document.getElementById('new-b1-height');
    const status = document.getElementById('new-b1-status');
    const dialog = document.getElementById('new-b1-dialog');

    const parseDim = el => {
      const raw = String(el?.value ?? '').trim();
      if (!raw || /[+\-*/×÷(]\s*$/.test(raw)) return NaN;
      return parseMathValue(raw);
    };

    const nl = parseDim(lEl);
    const nw = parseDim(wEl);
    const nh = parseDim(hEl);

    const invalid = [
      { val: nl, el: lEl, label: 'Largo' },
      { val: nw, el: wEl, label: 'Ancho' },
      { val: nh, el: hEl, label: 'Alto' }
    ].find(item => !Number.isFinite(item.val) || item.val <= 0 || item.val > 2000);

    if (invalid) {
      if (closeOnSuccess) {
        if (status) status.textContent = `Introduce un valor válido para ${invalid.label} (entre 1 y 2000 mm).`;
        invalid.el?.focus?.();
      }
      return false;
    }

    if (status) status.textContent = '';
    applyParametricResizeRealTime(nl, nw, nh);
    const sideL = document.getElementById('input-length');
    const sideW = document.getElementById('input-width');
    const sideH = document.getElementById('input-height');
    if (sideL) sideL.value = String(+nl.toFixed(2));
    if (sideW) sideW.value = String(+nw.toFixed(2));
    if (sideH) sideH.value = String(+nh.toFixed(2));
    if (closeOnSuccess && dialog?.open && typeof dialog.close === 'function') {
      dialog.close();
    }
    return true;
  }

  function getMyModelsForModal() {
    const allModels = allCatalogModels();
    const normalizar = value => String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const q = normalizar(myModelsModalSearch.trim());
    return allModels.filter(m => {
      const isMyModel = Boolean(m.userModel || (Array.isArray(m.modelCategories) && m.modelCategories.includes('user-models')));
      if (!isMyModel) return false;
      const mBoard = m.boardCode || 'C1';
      if (myModelsModalBoardFilter !== 'ALL' && mBoard !== myModelsModalBoardFilter) return false;
      if (!q) return true;
      const hay = normalizar(`${m.fefcoCode || ''} ${m.num} ${m.name} ${nombreModelo(m)} ${mBoard}`);
      return hay.includes(q);
    });
  }

  function renderMyModelsModalGrid() {
    const gridEl = document.getElementById('my-models-modal-grid');
    if (!gridEl) return;
    gridEl.innerHTML = '';
    myModelsModalObserver?.disconnect();
    const previewJobs = new WeakMap();

    const enqueue = card => {
      const item = previewJobs.get(card);
      catalogPreviewQueue = catalogPreviewQueue.then(async () => {
        if (!card.isConnected) return;
        await new Promise(resolve => setTimeout(resolve, 0));
        const flat = card.querySelector('.card-2d-canvas-wrap canvas');
        const folded = card.querySelector('.card-3d-thumb-wrap canvas');
        if (!flat || !folded) return;
        const cached = catalogPreviewCache.get(Number(item.num));
        if (cached) {
          for (const [target, source] of [[flat, cached.flat], [folded, cached.folded]]) {
            target.width = source.width;
            target.height = source.height;
            target.getContext('2d').drawImage(source, 0, 0);
          }
          return;
        }
        const model = item.userModel || item.bundledModel
          ? item.geometry
          : DielineEngine.buildDielineModelFromPacdora(item.knifeData, item);
        if (!model || !card.isConnected) return;
        drawMiniDielinePreview(flat, model);
        if (item.thumbnail3dDataUrl) {
          await drawSaved3DThumbnail(folded, item.thumbnail3dDataUrl, model);
        } else {
          drawCatalog3DPreview(folded, model);
        }
        const copy = source => {
          const c = document.createElement('canvas');
          c.width = source.width;
          c.height = source.height;
          c.getContext('2d').drawImage(source, 0, 0);
          return c;
        };
        catalogPreviewCache.set(Number(item.num), { flat: copy(flat), folded: copy(folded) });
        if (catalogPreviewCache.size > 80) catalogPreviewCache.delete(catalogPreviewCache.keys().next().value);
      }).catch(error => console.error('No se pudo generar la miniatura en modal:', item?.num, error));
    };

    if (window.IntersectionObserver) {
      myModelsModalObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            myModelsModalObserver.unobserve(entry.target);
            enqueue(entry.target);
          }
        }
      }, { root: gridEl, rootMargin: '140px' });
    }

    const items = getMyModelsForModal();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'my-models-modal-empty';
      empty.textContent = myModelsModalSearch.trim()
        ? 'No se encontraron modelos guardados que coincidan con tu búsqueda.'
        : 'Todavía no hay troqueles guardados en «Mis modelos» para este filtro.';
      gridEl.appendChild(empty);
      return;
    }

    const dialog = document.getElementById('my-models-modal');
    for (const item of items) {
      const card = document.createElement('div');
      card.setAttribute('role', 'listitem');
      card.tabIndex = 0;
      card.className = 'model-preview-card' + (state.activeFefcoEntry && Number(state.activeFefcoEntry.num) === Number(item.num) ? ' active' : '');
      const cleanDesc = nombreModelo(item);

      card.innerHTML = `
        <div class="card-split-previews">
          <div class="card-2d-canvas-wrap">
            <canvas width="360" height="240" aria-label="Plano 2D del modelo"></canvas>
          </div>
          <div class="card-3d-thumb-wrap">
            <canvas width="360" height="240" aria-label="Vista 3D del modelo"></canvas>
          </div>
        </div>
        <div class="card-model-title"></div>
        <div class="card-model-sub"></div>
      `;
      card.querySelector('.card-model-title').textContent = cleanDesc;
      const code = item.boardCode || 'C1', mm = UserLibrary.boardThicknessMm[code];
      const dimensions = item.bundledModel
        ? `Plano ${item.flatWidth}×${item.flatHeight} mm`
        : `${item.length}×${item.width}×${item.height} mm`;
      card.querySelector('.card-model-sub').textContent = `${dimensions} · ${code}${mm ? ' · ' + String(mm).replace('.', ',') + ' mm' : ''}`;
      card.title = `${cleanDesc} · ${code}`;
      card.appendChild(createFavoriteButton(item));

      const openModel = () => {
        loadFefcoModel(item, true);
        if (dialog?.open && typeof dialog.close === 'function') dialog.close();
      };
      card.addEventListener('click', openModel);
      card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openModel();
        }
      });

      gridEl.appendChild(card);
      previewJobs.set(card, item);
      if (myModelsModalObserver) myModelsModalObserver.observe(card);
      else enqueue(card);
    }
  }

  async function openMyModelsModal() {
    try { await userLibraryReady; } catch {}
    const dialog = document.getElementById('my-models-modal');
    if (!dialog) return;
    myModelsModalBoardFilter = 'ALL';
    myModelsModalSearch = '';
    const searchInput = document.getElementById('my-models-modal-search');
    if (searchInput) searchInput.value = '';
    document.querySelectorAll('#my-models-modal-boards .board-pill').forEach(pill => {
      pill.classList.toggle('active', pill.getAttribute('data-modal-board') === 'ALL');
    });
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    renderMyModelsModalGrid();
  }

  function initStartupAndThemeUI() {
    // Restaurar tema guardado (claro u oscuro)
    let savedTheme = 'light';
    try {
      const stored = window.localStorage?.getItem(THEME_STORAGE_KEY);
      if (stored === 'dark') savedTheme = 'dark';
    } catch {}
    applyAppTheme(savedTheme, false);

    document.getElementById('btn-theme-dark')?.addEventListener('click', () => {
      applyAppTheme(isDarkTheme() ? 'light' : 'dark', true);
    });

    document.getElementById('btn-theme-cimpack')?.addEventListener('click', () => {
      showThemeToast('Theme Cimpack estará disponible próximamente.');
    });

    // Botones de inicio rápido (debajo de Girar troquel 90°), Vicente y Reset de la app
    document.getElementById('btn-start-new-b1')?.addEventListener('click', () => {
      confirmUnsavedChanges(() => startNewB1Box());
    });
    document.getElementById('btn-start-new-dieline')?.addEventListener('click', () => {
      confirmUnsavedChanges(() => openMyModelsModal());
    });
    document.getElementById('btn-vicente-mode')?.addEventListener('click', () => {
      toggleVicenteFocusMode();
    });
    document.getElementById('btn-app-reset')?.addEventListener('click', () => {
      confirmUnsavedChanges(() => resetAppToInitialState());
    });

    // Modal accesible de medidas para Nueva Caja B1
    const b1Dialog = document.getElementById('new-b1-dialog');
    const b1Form = document.getElementById('new-b1-form');
    document.getElementById('new-b1-close')?.addEventListener('click', () => b1Dialog?.close?.());
    document.getElementById('new-b1-cancel')?.addEventListener('click', () => b1Dialog?.close?.());
    b1Form?.addEventListener('submit', e => {
      e.preventDefault();
      applyNewB1DimensionsFromModal(true);
    });
    ['new-b1-length', 'new-b1-width', 'new-b1-height'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', () => {
        applyNewB1DimensionsFromModal(false);
      });
    });

    // Modal central amplia de Biblioteca · Mis modelos
    const myModelsDialog = document.getElementById('my-models-modal');
    document.getElementById('my-models-modal-close')?.addEventListener('click', () => myModelsDialog?.close?.());
    myModelsDialog?.addEventListener('click', e => {
      if (e.target === myModelsDialog) myModelsDialog.close?.();
    });
    document.getElementById('my-models-modal-search')?.addEventListener('input', e => {
      myModelsModalSearch = e.target.value || '';
      renderMyModelsModalGrid();
    });
    document.querySelectorAll('#my-models-modal-boards .board-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        myModelsModalBoardFilter = pill.getAttribute('data-modal-board') || 'ALL';
        document.querySelectorAll('#my-models-modal-boards .board-pill').forEach(p => {
          p.classList.toggle('active', p === pill);
        });
        renderMyModelsModalGrid();
      });
    });
  }

  async function openDielineFile() {
    if (!window.__TAURI__?.core?.invoke) {
      document.getElementById('svg-file-input')?.click();
      return;
    }
    try {
      const file = await window.__TAURI__.core.invoke('open_dieline_file');
      if (!file) return;
      if (/\.dxf$/i.test(file.name)) openDxfImport(file.text, file.name);
      else loadSVGString(file.text, file.name, true);
      if (typeof updateHeaderOpenFileInfo === 'function') {
        updateHeaderOpenFileInfo(file.name, file.path || file.name);
      }
    } catch (error) {
      console.error('No se pudo abrir el troquel:', error);
      alert('No se pudo abrir el troquel: ' + (error?.message || String(error)));
    }
  }

  function updateHeaderOpenFileInfo(name, fullPath) {
    const box = document.getElementById('header-open-file-info');
    const nameEl = document.getElementById('header-file-name');
    const pathEl = document.getElementById('header-file-path');
    if (!box || !nameEl || !pathEl) return;
    if (!name) {
      box.classList?.add('hidden');
      box.title = '';
      nameEl.textContent = '';
      pathEl.textContent = '';
      return;
    }
    nameEl.textContent = name;
    pathEl.textContent = fullPath && fullPath !== name ? fullPath : '';
    box.title = fullPath || name;
    box.classList?.remove('hidden');
  }

  function initHeaderDropdowns() {
    const openBtn = document.getElementById('btn-header-open');
    const saveBtn = document.getElementById('btn-header-save');
    const saveMenu = document.getElementById('header-save-menu');

    function closeAllDropdowns() {
      if (saveMenu) saveMenu.classList.add('hidden');
      if (saveBtn) saveBtn.setAttribute('aria-expanded', 'false');
    }

    if (openBtn) {
      openBtn.onclick = () => {
        closeAllDropdowns();
        confirmUnsavedChanges(() => { openDielineFile(); });
      };
    }

    if (saveBtn && saveMenu) {
      saveBtn.onclick = (e) => {
        e.stopPropagation();
        const willOpen = saveMenu.classList.contains('hidden');
        closeAllDropdowns();
        if (willOpen) {
          saveMenu.classList.remove('hidden');
          saveBtn.setAttribute('aria-expanded', 'true');
        }
      };
    }

    window.addEventListener('click', (e) => {
      if (!e.target.closest('.header-dropdown-container')) {
        closeAllDropdowns();
      }
    });

    document.getElementById('menu-open-projects')?.addEventListener('click', () => {
      closeAllDropdowns();
      const projRail = document.querySelector('.rail-tab-btn[data-drawer-tab="projects"]');
      if (projRail) projRail.click();
    });

    document.getElementById('menu-open-artwork')?.addEventListener('click', () => {
      closeAllDropdowns();
      document.getElementById('artwork-file-input')?.click();
    });

    document.getElementById('menu-save-project')?.addEventListener('click', () => {
      closeAllDropdowns();
      saveCurrentProject();
    });

    document.getElementById('menu-save-library')?.addEventListener('click', () => {
      closeAllDropdowns();
      document.getElementById('btn-add-library')?.click();
    });

    document.getElementById('menu-export-svg')?.addEventListener('click', () => {
      closeAllDropdowns();
      downloadSelectedDielineFormat('svg');
      state.isModelModified = false;
      updateHeaderActiveModelUI();
    });

    document.getElementById('menu-export-dxf')?.addEventListener('click', () => {
      closeAllDropdowns();
      downloadSelectedDielineFormat('dxf');
      state.isModelModified = false;
      updateHeaderActiveModelUI();
    });

    document.getElementById('menu-export-glb')?.addEventListener('click', () => {
      closeAllDropdowns();
      downloadSelectedDielineFormat('glb');
    });

    document.getElementById('menu-export-pdf')?.addEventListener('click', () => {
      closeAllDropdowns();
      downloadSelectedDielineFormat('pdf');
    });

    document.getElementById('menu-export-png')?.addEventListener('click', () => {
      closeAllDropdowns();
      downloadSelectedDielineFormat('png');
    });

    document.getElementById('menu-publish-client')?.addEventListener('click', () => {
      closeAllDropdowns();
    });

    document.getElementById('menu-create-blend')?.addEventListener('click', () => {
      closeAllDropdowns();
      createBlendScene();
    });
  }

  function getEffectivePartTargetFaceId() {
    const baseFaces = state.parametricDieline?.faces || state.dieline?.faces || [];
    if (state.selectedFaceId !== null && state.selectedFaceId !== undefined) {
      if (baseFaces.some(f => String(f.id) === String(state.selectedFaceId))) {
        return state.selectedFaceId;
      }
      const curFace = state.dieline?.faces?.find(f => String(f.id) === String(state.selectedFaceId));
      if (curFace && curFace.parentId !== undefined && curFace.parentId !== null && baseFaces.some(f => String(f.id) === String(curFace.parentId))) {
        return curFace.parentId;
      }
    }
    if (state.partTargetFaceId !== null && state.partTargetFaceId !== undefined && baseFaces.some(f => String(f.id) === String(state.partTargetFaceId))) {
      return state.partTargetFaceId;
    }
    return null;
  }

  function getEffectivePartTargetFaceIds() {
    const baseFaces = state.parametricDieline?.faces || state.dieline?.faces || [];
    const rawIds = Array.isArray(state.selectedFaceIds) && state.selectedFaceIds.length
      ? state.selectedFaceIds
      : (state.selectedFaceId !== null && state.selectedFaceId !== undefined ? [state.selectedFaceId] : []);
    const resolved = [];
    for (const id of rawIds) {
      if (baseFaces.some(f => String(f.id) === String(id))) {
        if (!resolved.some(x => String(x) === String(id))) resolved.push(id);
      } else {
        const curFace = state.dieline?.faces?.find(f => String(f.id) === String(id));
        if (curFace && curFace.parentId !== undefined && curFace.parentId !== null && baseFaces.some(f => String(f.id) === String(curFace.parentId))) {
          if (!resolved.some(x => String(x) === String(curFace.parentId))) resolved.push(curFace.parentId);
        }
      }
    }
    if (!resolved.length) {
      const single = getEffectivePartTargetFaceId();
      if (single !== null && single !== undefined) resolved.push(single);
    }
    return resolved;
  }

  function rebuildModelWithParts(baseModel, includeDraft = true) {
    if (!baseModel || !DielineEngine.applyPartVariationToModel) return baseModel;
    let ops = [...(state.appliedParts || [])];
    if (includeDraft && state.draftPart && state.draftPart.partKey && state.draftPart.partKey !== 'standard') {
      if (state.draftPart.partKey === 'copy_lid' || state.draftPart.partKey === 'auto_bottom') {
        ops = ops.filter(p => p.partKey !== 'copy_lid' && p.partKey !== 'auto_bottom');
      }
      ops.push(state.draftPart);
    }
    if (ops.length === 0) return baseModel;
    let current = baseModel;
    let lastError = null;
    let lastTargetFaceId = null;
    let lastDoubleSide = null;
    for (const op of ops) {
      if (!op || !op.partKey || op.partKey === 'standard') continue;
      const next = DielineEngine.applyPartVariationToModel(current, op.partKey, {
        ...(op.params || {}),
        targetFaceId: op.targetFaceId,
        targetFaceIds: op.targetFaceIds
      });
      if (next) {
        lastError = next.partError || null;
        if (next.partTargetFaceId !== undefined && next.partTargetFaceId !== null) {
          lastTargetFaceId = next.partTargetFaceId;
        }
        if (next.partDoubleFlapsSide) lastDoubleSide = next.partDoubleFlapsSide;
        current = next;
      }
    }
    if (lastError) current = { ...current, partError: lastError };
    if (lastTargetFaceId !== null) current = { ...current, partTargetFaceId: lastTargetFaceId };
    if (lastDoubleSide) current = { ...current, partDoubleFlapsSide: lastDoubleSide };
    return current;
  }

  function commitDraftPart() {
    const draft = state.draftPart;
    if (!draft || !draft.partKey || draft.partKey === 'standard') {
      state.draftPart = null;
      return;
    }
    // Guardar la última configuración usada para este tipo de pieza
    if (draft.params && Object.keys(draft.params).length > 0) {
      state.partParams[draft.partKey] = { ...(state.partParams[draft.partKey] || {}), ...draft.params };
    }
    if (!state.dieline?.partError) {
      if (!Array.isArray(state.appliedParts)) state.appliedParts = [];
      if (draft.partKey === 'double_flaps' && draft.side) {
        const existingIdx = state.appliedParts.findIndex(p => p.partKey === 'double_flaps' && p.side === draft.side);
        if (existingIdx >= 0) state.appliedParts[existingIdx] = { ...draft, params: { ...(draft.params || {}) } };
        else state.appliedParts.push({ ...draft, params: { ...(draft.params || {}) } });
      } else if (draft.partKey === 'copy_lid' || draft.partKey === 'auto_bottom') {
        state.appliedParts = state.appliedParts.filter(p => p.partKey !== 'copy_lid' && p.partKey !== 'auto_bottom');
        state.appliedParts.push({ ...draft, params: { ...(draft.params || {}) } });
      } else {
        state.appliedParts.push({ ...draft, params: { ...(draft.params || {}) } });
      }
    }
    state.draftPart = null;
  }

  function formatPartStatusMessage(model, partKey) {
    if (!model) return 'Cambios en tiempo real en el plano y el 3D.';
    if (model.partError) return model.partError;
    if (partKey === 'copy_lid') {
      const modeText = Number(model.partOptions?.reverseLid) === 1
        ? 'tapa encontrada (cara opuesta)'
        : 'espejo directo (misma cara)';
      return `Configuración de la tapa copiada en la base con ${modeText}, manteniendo retranqueos y detalles entre solapas.`;
    }
    if (partKey === 'auto_bottom') {
      return 'Base de fondo automático aplicada (hendidos a 45°, corte vertical en el centro de cara y apoyo a mitad de ancho).';
    }
    if (partKey === 'double_flaps' && model.partDoubleFlapsSide) {
      const sideLabel = model.partDoubleFlapsSide === 'top' ? '4 solapas superiores' : '4 solapas inferiores';
      const clearance = model.partOptions?.clearance ?? 2;
      return `Solapas dobles aplicadas a las ${sideLabel} (ancho - ${clearance} mm). Pulsa «Listo» para añadir más piezas.`;
    }
    if (partKey === 'chamfer' && Array.isArray(model.partTargetFaceIds) && model.partTargetFaceIds.length > 1) {
      return `Chaflán aplicado en ${model.partTargetFaceIds.length} áreas seleccionadas. Pulsa «Listo» para seguir aplicando.`;
    }
    const appliedFace = model.partTargetFaceId !== undefined && model.partTargetFaceId !== null
      ? model.faces?.find(f => String(f.id) === String(model.partTargetFaceId))
      : null;
    return appliedFace
      ? `Aplicado en «${appliedFace.label || appliedFace.name || '#' + appliedFace.id}». Pulsa «Listo» para seguir aplicando en otras áreas.`
      : 'Cambios en tiempo real en el plano y el 3D.';
  }

  function applyCurrentPartVariation(shouldRecordUndo = true) {
    if (!state.parametricDieline || !DielineEngine.applyPartVariationToModel) return;
    if (shouldRecordUndo) recordUndoState();
    const modified = rebuildModelWithParts(state.parametricDieline, true);
    if (modified) {
      state.dieline = modified;
      const status = document.getElementById('part-options-status');
      if (status) {
        const key = state.draftPart?.partKey || state.activePart;
        status.textContent = formatPartStatusMessage(modified, key);
      }
      rebuild3DMesh();
      setMasterFold(state.masterFold);
      render2FDieline();
    }
  }

  function finishPartEditing() {
    if (partUpdateFrame) { cancelAnimationFrame(partUpdateFrame); partUpdateFrame = 0; }
    if (state.draftPart) { applyCurrentPartVariation(false); commitDraftPart(); applyCurrentPartVariation(false); }
    state.selectingChamferFlaps = false;
    document.getElementById('part-options-dialog')?.close();
    updateSelectionHighlight();
  }

  let partUpdateFrame = 0;
  function openPartOptions(key) {
    const dialog = document.getElementById('part-options-dialog');
    const fields = document.getElementById('part-options-fields');
    if (!dialog || !fields || !state.parametricDieline) return;
    fields.replaceChildren();
    const selectFlaps = document.getElementById('part-select-flaps');
    selectFlaps.hidden = key !== 'chamfer';
    selectFlaps.setAttribute('aria-pressed', String(state.selectingChamferFlaps));
    selectFlaps.onclick = () => {
      state.selectingChamferFlaps = !state.selectingChamferFlaps;
      state.pickingBaseMode = false; state.pickingSupportMode = false; state.hingeSelectionMode = false;
      state.selectedFaceIds = [...(state.draftPart?.targetFaceIds || [])];
      state.selectedFaceId = state.selectedFaceIds[0] ?? null;
      updateSelectionHighlight(); render2FDieline(); openPartOptions(key);
    };
    const titles = {
      handle: 'Asa',
      thumb_notch: 'Uñero',
      tab_lock: 'Pestaña de cierre',
      side_locks: 'Machos y hembras',
      double_flaps: 'Solapas dobles',
      auto_bottom: 'Fondo automático',
      copy_lid: 'Copiar tapa',
      windows: 'Ventanas',
      chamfer: 'Chaflanar'
    };
    document.getElementById('part-options-title').textContent = titles[key] || 'Variación de pieza';
    const controls = new Map();
    if (!state.partParams[key]) state.partParams[key] = {};
    const committedBase = rebuildModelWithParts(state.parametricDieline, false);
    const targetFaceId = state.draftPart?.targetFaceId ?? state.partTargetFaceId ?? getEffectivePartTargetFaceId();
    const targetFaceIds = state.draftPart?.targetFaceIds ?? getEffectivePartTargetFaceIds();
    let localParams = { ...(state.partParams[key] || {}), ...(state.draftPart?.params || {}) };
    let settings = DielineEngine.getPartVariationSettings(committedBase, key, { ...localParams, targetFaceId, targetFaceIds });
    localParams = { ...settings.params };
    if (state.draftPart && state.draftPart.partKey === key) {
      state.draftPart.params = { ...localParams };
    }
    const sync = () => {
      settings = DielineEngine.getPartVariationSettings(committedBase, key, { ...localParams, targetFaceId, targetFaceIds });
      localParams = { ...settings.params };
      if (state.draftPart && state.draftPart.partKey === key) {
        state.draftPart.params = { ...localParams };
      }
      for (const [name, control] of controls) {
        const limit = settings.limits[name];
        if (limit) {
          for (const input of [control.number, control.slider]) {
            if (input) {
              input.min = limit.min;
              input.max = limit.max;
              input.value = settings.params[name];
            }
          }
        } else if (control.number) {
          control.number.value = settings.params[name];
        }
        control.row.hidden = (name === 'distance' || name === 'gap') && Number(settings.params.count) < 2;
      }
    };
    const change = (name, value) => {
      const numVal = Number(value);
      localParams[name] = numVal;
      state.partParams[key][name] = numVal;
      sync();
      if (!partUpdateFrame) partUpdateFrame = requestAnimationFrame(() => {
        partUpdateFrame = 0;
        applyCurrentPartVariation(false);
      });
    };
    const definitions = key === 'handle'
      ? [['rotate90','Orientación'],['width','Ancho del asa (mm)'],['length','Largo del asa (mm)'],['radius','Radio de las esquinas (mm)'],['offsetX','Posición X (mm)'],['offsetY','Posición Y (mm)']]
      : key === 'thumb_notch'
        ? [['count','Número de uñeros'],['radius','Radio del uñero (mm)'],['distance','Distancia entre centros (mm)']]
        : key === 'side_locks'
          ? [['count','Número de encastres'],['length','Largo del macho / hembra (mm)'],['distance','Distancia entre centros (mm)'],['radius','Radio de las esquinas (mm)'],['depth','Saliente del macho (mm)']]
          : key === 'double_flaps'
            ? [['clearance','Holgura (-mm)']]
            : key === 'auto_bottom'
              ? [['clearance','Holgura entre solapas (mm)']]
              : key === 'copy_lid'
                ? [['reverseLid','Orientación en la base']]
                : key === 'windows'
              ? [['count','Número de ventanas'],['length','Ancho de ventana (mm)'],['width','Alto de ventana (mm)'],['radius','Radio de esquinas (mm)'],['distance','Distancia entre centros (mm)'],['offsetX','Posición X (mm)'],['offsetY','Posición Y (mm)']]
              : key === 'chamfer'
                ? [['angle','Ángulo del chaflán (°)'],['size','Tamaño del chaflán (mm)']]
                : [['length','Ancho de la pestaña (mm)'],['depth','Fondo de la pestaña (mm)']];
    for (const [name, label] of definitions) {
      const row = document.createElement('label'); row.className = 'part-option-field';
      const title = document.createElement('span'); title.textContent = label;
      let number, slider;
      if (name === 'count' || name === 'rotate90' || name === 'reverseLid') {
        number = document.createElement('select');
        const selectOptions = name === 'rotate90'
          ? [[0, '0° (Horizontal)'], [1, '90° (Girar 90°)']]
          : name === 'reverseLid'
            ? [[0, 'Espejo directo (misma cara)'], [1, 'Tapa encontrada (cara opuesta)']]
            : key === 'side_locks'
            ? [[1, 'Uno'], [2, 'Dos'], [3, 'Tres']]
            : key === 'windows'
              ? [[1, 'Una'], [2, 'Dos'], [3, 'Tres']]
              : [[1, 'Uno'], [2, 'Dos']];
        for (const [value, text] of selectOptions) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          number.appendChild(option);
        }
        number.value = settings.params[name] ?? selectOptions[0][0];
        number.addEventListener('change', () => change(name, number.value));
        row.append(title, number);
      } else {
        number = document.createElement('input'); number.type = 'number'; number.step = '0.5'; number.setAttribute('aria-label', label);
        slider = document.createElement('input'); slider.type = 'range'; slider.step = '0.5'; slider.setAttribute('aria-label', label + ' · deslizador');
        number.addEventListener('input', () => { if (number.value !== '') change(name, number.value); });
        slider.addEventListener('input', () => change(name, slider.value));
        row.append(title, number, slider);
      }
      controls.set(name, {row, number, slider});
      fields.appendChild(row);
    }
    sync();
    document.getElementById('part-options-status').textContent = state.selectingChamferFlaps ? 'Pulsa las solapas en el plano o en 3D para marcarlas o desmarcarlas. Seleccionadas: ' + (state.draftPart?.targetFaceIds?.length || 0) : formatPartStatusMessage(state.dieline, key);
    const finishPartEdit = finishPartEditing;
    dialog.oncancel = event => { event.preventDefault(); finishPartEditing(); };
    document.getElementById('part-options-close').onclick = finishPartEdit;
    document.getElementById('part-options-done').onclick = finishPartEdit;
    if (!dialog.open) dialog.show();
  }

  function getDetailGroups(baseModel, currentModel) {
    const faces = currentModel.faces.filter(f => f.role && f.role.includes('FLAP') && f.bounds.width > 2 && f.bounds.height > 2);
    const byId = new Map(faces.map(f => [f.id, f]));
    const visited = new Set();
    const groups = [];
    for (const face of faces) {
      if (visited.has(face.id)) continue;
      const original = baseModel.faces.find(f => f.id === face.id) || face;
      const axis = original.bounds.width < original.bounds.height ? 'x' : 'y';
      const span = f => axis === 'x' ? f.bounds.width : f.bounds.height;
      const members = [face];
      visited.add(face.id);
      for (let i = 0; i < members.length; i++) {
        const base = baseModel.faces.find(f => f.id === members[i].id) || members[i];
        for (const mirror of ['x', 'y']) {
          const partner = DielineEngine.findSymmetricFace(baseModel, base, axis, mirror);
          const current = partner && byId.get(partner.id);
          if (!current || visited.has(current.id) || Math.abs(span(current) - span(face)) > 0.35) continue;
          members.push(current);
          visited.add(current.id);
        }
      }
      groups.push({axis, members, value: span(face)});
    }
    return groups;
  }

  function renderDetailsTabUI() {
    const container = document.getElementById('details-params-container');
    if (!container || !state.dieline) return;
    container.innerHTML = '';
    const groups = getDetailGroups(state.baseDieline, state.parametricDieline || state.dieline);
    if (!groups.length) { container.textContent = 'No se han identificado solapas editables en este plano.'; return; }
    const help = document.createElement('p'); help.className = 'project-note';
    help.textContent = 'Las piezas simétricas comparten una medida. Los ajustes pueden afectar a piezas vecinas.';
    container.appendChild(help);
    if (Object.keys(state.openParamsValues).length) {
      const reset = document.createElement('button'); reset.className = 'btn-outline'; reset.textContent = 'Restablecer medidas';
      reset.addEventListener('click', () => { state.openParamsValues = {}; applyParametricResizeRealTime(state.paramL, state.paramW, state.paramH); renderDetailsTabUI(); });
      container.appendChild(reset);
    }
    for (const {axis, members, value} of groups) {
      const face = members[0];
      const row = document.createElement('label'); row.className = 'detail-row';
      const title = document.createElement('span'); title.className = 'detail-name';
      if (members.length > 1) {
        let common = face.name.replace(/\s*\([^)]*\)/g, '').replace(/Izquierda|Derecha|Superior|Inferior|Izq\.?|Der\.?|Sup\.?|Inf\.?/gi, '').trim();
        if (face.pacdoraName && common.endsWith(face.pacdoraName)) common = common.slice(0, -face.pacdoraName.length).trim();
        title.textContent = common.replace(/\s+/g, ' ') + ' (' + members.map(f => f.pacdoraName || f.id).join(' / ') + ')';
      } else title.textContent = face.name;
      const wrap = document.createElement('div'); wrap.className = 'detail-input-wrap';
      const input = document.createElement('input'); input.type = 'number'; input.className = 'detail-num-input';
      input.value = +value.toFixed(3); input.min = 2; input.max = 2000; input.step = 'any';
      const unit = document.createElement('span'); unit.textContent = 'mm';
      input.addEventListener('change', () => {
        const target = Number(input.value);
        if (!Number.isFinite(target) || target < 2 || target > 2000) { input.value = +value.toFixed(3); return; }
        for (const member of members) state.openParamsValues['band:' + member.id + ':' + axis] = target;
        applyParametricResizeRealTime(state.paramL, state.paramW, state.paramH);
        renderDetailsTabUI();
      });
      wrap.append(input, unit); row.append(title, wrap); container.appendChild(row);
    }
  }

  async function saveExport(blob, filename) {
    try {
      if (window.__TAURI__?.core?.invoke) {
        const data = Array.from(new Uint8Array(await blob.arrayBuffer()));
        await window.__TAURI__.core.invoke('save_export', { filename, data });
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (error) {
      console.error('Error guardando exportación:', error);
      alert('No se pudo guardar el archivo: ' + (error.message || error));
    }
  }

  function downloadSelectedDielineFormat(fmt) {
    if (!state.dieline) return;
    const model = state.dieline;
    const cleanName = (state.fileName || 'dieline').replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dimsSuffix = `${state.paramL}x${state.paramW}x${state.paramH}mm`;

    const triggerDownload = (blobOrStr, ext, mime) => {
      const blob = typeof blobOrStr === 'string' ? new Blob([blobOrStr], { type: mime }) : blobOrStr;
      saveExport(blob, `${cleanName}_${dimsSuffix}_1_1.${ext}`);
    };

    switch (fmt) {
      case 'ai':
        if (DielineEngine.exportDielineToPDF) {
          const aiData = DielineEngine.exportDielineToPDF(model, state.bleedMm, true);
          triggerDownload(aiData, 'ai', 'application/postscript');
        }
        break;
      case 'pdf':
        if (DielineEngine.exportDielineToPDF) {
          const pdfData = DielineEngine.exportDielineToPDF(model, state.bleedMm, false);
          triggerDownload(pdfData, 'pdf', 'application/pdf');
        }
        break;
      case 'dxf':
        if (DielineEngine.exportDielineToDXF) {
          const dxfData = DielineEngine.exportDielineToDXF(model, state.bleedMm);
          triggerDownload(dxfData, 'dxf', 'application/dxf');
        }
        break;
      case 'svg':
        if (DielineEngine.exportDielineToSVG) {
          const svgData = DielineEngine.exportDielineToSVG(model, state.bleedMm);
          triggerDownload(svgData, 'svg', 'image/svg+xml;charset=utf-8');
        }
        break;
      case 'glb':
        exportGLBForBlender();
        break;
      case 'png':
        exportPNGSnapshot();
        break;
    }
  }

  function initDrawerCatalogUI() {
    const searchInput = document.getElementById('drawer-dielines-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.fefcoSearch = e.target.value;
        catalogLimit = 60;
        renderDrawerCatalogList();
      });
    }

    const catChips = document.querySelectorAll('.cat-chip');
    catChips.forEach(chip => {
      chip.addEventListener('click', () => {
        catChips.forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        state.catalogCategory = chip.getAttribute('data-cat-slug');
        catalogLimit = 60;
        renderDrawerCatalogList();
      });
    });

    const boardPills = document.querySelectorAll('.board-pill');
    boardPills.forEach(pill => {
      pill.addEventListener('click', () => {
        boardPills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        state.selectedBoardFilter = pill.getAttribute('data-board') || 'C1';
        catalogLimit = 60;
        renderDrawerCatalogList();
      });
    });
  }

  function nombreModelo(item) {
    if(item.userModel || item.bundledModel)return item.name;
    const text = (item.name || '').toLowerCase();
    if (item.fefcoCode) return 'Caja ' + item.fefcoCode;
    if (text.includes('mailer') || text.includes('shipping')) return 'Caja de envío';
    if (text.includes('tuck end') || text.includes('tuck top')) return 'Caja con lengüeta';
    if (text.includes('display')) return 'Caja expositora';
    if (text.includes('window')) return 'Caja con ventana';
    if (text.includes('gift')) return 'Caja de regalo';
    if (text.includes('drawer') || text.includes('sleeve')) return 'Caja deslizante';
    if (text.includes('tray')) return 'Bandeja';
    if (text.includes('envelope')) return 'Sobre';
    if (text.includes('bag') || text.includes('pouch')) return 'Bolsa';
    if (text.includes('insert')) return 'Separador';
    if (text.includes('lid') || text.includes('flip top')) return 'Caja con tapa';
    if (text.includes('box')) return 'Caja';
    return 'Troquel';
  }

  // Edits are applied to a private model snapshot until explicitly saved.
  let vectorEditing=false, vectorSelection=null;
  let vectorTool='select', lastUsedVectorTool=null, vectorDraft=null, vectorPointer=null, holeDrag=null, boxSelect=null, boxSelectCandidate=null, penDrag=null;
  let guideOrientation = 'h';
  let mirrorAxisOrientation = 'v';
  let selectBoxMode = false;
  let selectSameColor = false;
  let lastSelectedAnchor = null;
  let activeStrokeColor = '#009ee3';
  function getSegmentEffectiveColor(seg, kind) {
    return String(seg?.strokeColor || (kind === 'fold' ? '#e5007d' : '#009ee3')).toLowerCase();
  }
  function getSelectionGlowColor(entries) {
    const colors = new Set();
    for (const item of entries) {
      if (!item || !item.s) continue;
      colors.add(getSegmentEffectiveColor(item.s, item.kind));
    }
    if (colors.size === 1) return [...colors][0];
    if (colors.size > 1) return '#ffffff';
    return '#00e5ff';
  }
  function buildMultiSelectionFromItems(items) {
    if (!Array.isArray(items) || !items.length) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const it of items) {
      const s = it.s;
      if (!s) continue;
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    }
    return { type: 'multi', box: { minX, maxX, minY, maxY }, items };
  }
  function findSegmentsByColor(model, targetColor) {
    const col = String(targetColor || '#009ee3').toLowerCase();
    const out = [];
    for (const kind of ['cut', 'fold']) {
      const segs = kind === 'fold' ? (model?.foldSegments || []) : (model?.cutSegments || []);
      segs.forEach((s, index) => {
        if (getSegmentEffectiveColor(s, kind) === col) out.push({ s, kind, index });
      });
    }
    return out;
  }
  let parallelLockedDist = null;
  let lastParallelDist = null;
  let moveCopyRepeatDist = null;
  let lastMoveDist = null;
  let moveShiftHeld = false;
  let moveCtrlHeld = false;
  let lastCanvas2DMouse = { x: 0, y: 0, screenX: NaN, screenY: NaN, over: false };
  function commitPenPath(path) {
    if (!state.dieline || !path || !Array.isArray(path.nodes) || path.nodes.length < 2) return;
    const res = VectorCAD.upsertBezierPath(state.dieline, path);
    commitVectorEdit(res.model);
  }
  function findClosedRegionAtPoint(model, pt) {
    if (!model || !pt) return null;
    // 1. Buscar en caras cerradas detectadas (preferir la de menor área si hay anidadas)
    const candidates = [];
    for (const face of (model.faces || [])) {
      if (!Array.isArray(face.polygon) || face.polygon.length < 3) continue;
      if (DielineEngine.pointInPolygon(pt, face.polygon) && !(face.holes || []).some(h => DielineEngine.pointInPolygon(pt, h))) {
        candidates.push({
          id: 'face-' + face.id,
          polygon: face.polygon,
          holes: face.holes || [],
          area: Number(face.areaMm2 || face.area || 0) || Math.abs((face.bounds?.width || 1) * (face.bounds?.height || 1))
        });
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => a.area - b.area);
      return candidates[0];
    }
    // 2. Fallback: trazos Bézier cerrados directamente
    for (const bp of (model.bezierPaths || [])) {
      if (!bp.closed) continue;
      const poly = VectorCAD.sampleBezierPathPoints(bp, 24);
      if (poly.length >= 3 && DielineEngine.pointInPolygon(pt, poly)) {
        return { id: 'bp-' + bp.id, polygon: poly, holes: [], area: 1 };
      }
    }
    return null;
  }
  function parseOptionalPositive(id) {
    const raw = String(document.getElementById(id)?.value ?? '').trim().replace(',', '.');
    if (!raw) return null;
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : null;
  }
  function parseOptionalFinite(id) {
    const raw = String(document.getElementById(id)?.value ?? '').trim().replace(',', '.');
    if (!raw) return null;
    const val = Number(raw);
    return Number.isFinite(val) ? val : null;
  }
  function computeLineEndPoint(start, cursor, fixedLen, fixedAngleDeg) {
    if (fixedAngleDeg !== null && fixedAngleDeg !== undefined && Number.isFinite(fixedAngleDeg)) {
      const rad = fixedAngleDeg * Math.PI / 180;
      const ux = Math.cos(rad);
      const uy = -Math.sin(rad);
      if (fixedLen > 0) {
        return { x: start.x + ux * fixedLen, y: start.y + uy * fixedLen };
      }
      const proj = (cursor.x - start.x) * ux + (cursor.y - start.y) * uy;
      return { x: start.x + ux * proj, y: start.y + uy * proj };
    }
    if (fixedLen > 0) {
      const ang = Math.atan2(cursor.y - start.y, cursor.x - start.x);
      return { x: start.x + Math.cos(ang) * fixedLen, y: start.y + Math.sin(ang) * fixedLen };
    }
    return cursor;
  }
  function updateMoveLockedUI() {
    const badge = document.getElementById('vector-move-locked-badge');
    const copyChk = document.getElementById('vector-move-copy-repeat');
    const isLocked = moveCopyRepeatDist !== null && moveCopyRepeatDist > 0;
    if (copyChk) copyChk.checked = isLocked;
    if (!badge) return;
    if (isLocked) {
      badge.textContent = `📋 Copiar ${moveCopyRepeatDist} mm`;
      badge.classList?.remove?.('hidden');
    } else {
      badge.textContent = '';
      badge.classList?.add?.('hidden');
    }
  }
  function updateParallelLockedUI() {
    const badge = document.getElementById('vector-parallel-locked-badge');
    const repeatChk = document.getElementById('vector-parallel-repeat');
    const isLocked = parallelLockedDist !== null && parallelLockedDist > 0;
    if (repeatChk) repeatChk.checked = isLocked;
    if (!badge) return;
    if (isLocked) {
      badge.textContent = `🔒 ${parallelLockedDist} mm`;
      badge.classList?.remove?.('hidden');
    } else {
      badge.textContent = '';
      badge.classList?.add?.('hidden');
    }
  }
  function resetVectorToolInputs() {
    const clearIds = [
      'vector-line-len',
      'vector-line-angle',
      'vector-rect-width',
      'vector-rect-height',
      'vector-circle-radius',
      'vector-circle-diam',
      'vector-handle-width',
      'vector-handle-height',
      'vector-handle-radius',
      'vector-guide-angle',
      'vector-mirror-angle',
      'vector-array-angle',
      'vector-parallel-dist',
      'vector-move-dist',
      'vector-scale-origin'
    ];
    for (const id of clearIds) {
      const el = document.getElementById(id);
      if (el) el.value = '';
    }
    const defaults = [
      ['vector-hole-dx', '0'],
      ['vector-hole-dy', '0'],
      ['vector-box-xy', '-20 0'],
      ['vector-scale-factor', '1'],
      ['vector-value', '5'],
      ['vector-corner-value', '5'],
      ['vector-mirror-count', '1'],
      ['vector-array-count', '1'],
      ['vector-kind', 'cut']
    ];
    for (const [id, val] of defaults) {
      const el = document.getElementById(id);
      if (el) el.value = val;
    }
    const mirrorCopyChk = document.getElementById('vector-mirror-copy');
    if (mirrorCopyChk) mirrorCopyChk.checked = true;
    const boxCopy = document.getElementById('vector-box-is-copy');
    if (boxCopy) boxCopy.checked = false;
    guideOrientation = 'h';
    mirrorAxisOrientation = 'v';
    selectBoxMode = false;
    selectSameColor = false;
    const sameColChk = document.getElementById('vector-select-same-color');
    if (sameColChk) sameColChk.checked = false;
    document.getElementById('vector-btn-mirror-v')?.classList?.add?.('active');
    document.getElementById('vector-btn-mirror-h')?.classList?.remove?.('active');
    activeStrokeColor = '#009ee3';
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.canvas-color-dot').forEach(dot => {
        dot.classList.toggle('active', String(dot.dataset?.paletteColor || '').toLowerCase() === '#009ee3');
      });
    }
    parallelLockedDist = null;
    lastParallelDist = null;
    moveCopyRepeatDist = null;
    lastMoveDist = null;
    moveShiftHeld = false;
    moveCtrlHeld = false;
    updateParallelLockedUI();
    updateMoveLockedUI();
    document.getElementById('vector-btn-guide-h')?.classList?.add?.('active');
    document.getElementById('vector-btn-guide-v')?.classList?.remove?.('active');
  }
  function vectorInside(p, poly) {
    let inside=false;
    for(let i=0,j=poly.length-1;i<poly.length;j=i++) { const a=poly[i],b=poly[j]; if ((a.y>p.y)!==(b.y>p.y) && p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) inside=!inside; }
    return inside;
  }
  function vectorBounds(poly) {
    const xs=poly.map(p=>p.x),ys=poly.map(p=>p.y);
    return {minX:Math.min(...xs),maxX:Math.max(...xs),minY:Math.min(...ys),maxY:Math.max(...ys)};
  }
  function vectorEdgesCross(a, b) {
    const cross=(p,q,r)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
    for(let i=0;i<a.length;i++) for(let j=0;j<b.length;j++) {
      const p=a[i],q=a[(i+1)%a.length],r=b[j],s=b[(j+1)%b.length];
      if(cross(p,q,r)*cross(p,q,s)<=0 && cross(r,s,p)*cross(r,s,q)<=0 &&
         Math.max(Math.min(p.x,q.x),Math.min(r.x,s.x))<=Math.min(Math.max(p.x,q.x),Math.max(r.x,s.x)) &&
         Math.max(Math.min(p.y,q.y),Math.min(r.y,s.y))<=Math.min(Math.max(p.y,q.y),Math.max(r.y,s.y))) return true;
    }
    return false;
  }

  function vectorMessage(message) { document.getElementById('vector-status').textContent=message; }
  function vectorLine() { return vectorSelection?.type==='line' ? VectorCAD.get(state.dieline,vectorSelection) : null; }
  function selectDimType(type) {
    state.activeDimType = type;
    ['l', 'w', 'h', 'free'].forEach(k => {
      const code = k === 'free' ? 'Libre' : k.toUpperCase();
      const btn = document.getElementById('vector-btn-dim-type-' + k);
      if (btn && btn.classList) btn.classList.toggle('active', code === type);
    });

    const badge = document.getElementById('vector-dim-val-badge');
    const hint = document.getElementById('vector-dim-hint');

    if (type === 'Libre') {
      if (vectorSelection?.type === 'dimension' && !['L', 'W', 'H'].includes(vectorSelection.arrow?.lineName)) {
        if (badge) badge.textContent = `Cota libre: ${(DielineEngine.measureDimensionArrow(vectorSelection.arrow)).toFixed(1)} mm`;
      } else {
        vectorSelection = null;
        if (badge) badge.textContent = 'Cota libre (distancia informativa)';
      }
      if (hint) hint.textContent = "Pulsa 'Añadir cota' y marca 2 puntos en el lienzo para medir cualquier distancia.";
    } else {
      const arrow = (state.dieline?.sizeArrowData || []).find(a => a.lineName === type);
      if (arrow) {
        vectorSelection = { type: 'dimension', arrow };
        if (badge) badge.textContent = `Cota ${type}: ${(DielineEngine.measureDimensionArrow(arrow)).toFixed(1)} mm`;
        if (hint) hint.textContent = `Cota ${type} seleccionada. Pulsa 'Borrar cota' para eliminarla o 'Añadir cota' para redibujarla.`;
      } else {
        vectorSelection = null;
        if (badge) badge.textContent = `Sin cota ${type} definida`;
        if (hint) hint.textContent = `No hay cota ${type}. Pulsa 'Añadir cota' y marca 2 puntos en el troquel para trazarla.`;
      }
    }
    render2FDieline();
  }

  function vectorRefreshControls() {
    const sel=vectorSelection,model=state.dieline,hole=sel?.type==='hole'?model?.faces[sel.face]?.holes?.[sel.index]:null;
    const line=vectorLine();
    document.getElementById('vector-color-controls').hidden=!line;
    document.getElementById('vector-hole-controls').hidden=!hole;
    document.getElementById('vector-selection').textContent=hole?'Agujero seleccionado':(sel?.type==='guide'?'Guía seleccionada':line?(sel.kind==='fold'?'Hendido seleccionado':'Corte seleccionado'):'Sin selección');
    if(hole) {const b=vectorBounds(hole);document.getElementById('vector-hole-width').value=(b.maxX-b.minX).toFixed(2);document.getElementById('vector-hole-height').value=(b.maxY-b.minY).toFixed(2);}
    if(line&&vectorTool==='select')document.getElementById('vector-kind').value=sel.kind||'cut';
    document.getElementById('vector-undo').disabled=!vectorHistory.length;
    document.getElementById('vector-redo').disabled=!vectorRedo.length;

    const modal = document.getElementById('vector-tool-modal');
    const lineFields = document.getElementById('vector-modal-line-fields');
    const penFields = document.getElementById('vector-modal-pen-fields');
    const fillFields = document.getElementById('vector-modal-fill-fields');
    const strokeFields = document.getElementById('vector-modal-stroke-fields');
    const selectFields = document.getElementById('vector-modal-select-fields');
    const mirrorFields = document.getElementById('vector-modal-mirror-fields');
    const arrayFields = document.getElementById('vector-modal-array-fields');
    const groupFields = document.getElementById('vector-modal-group-fields');
    const rectFields = document.getElementById('vector-modal-rect-fields');
    const circleFields = document.getElementById('vector-modal-circle-fields');
    const handleFields = document.getElementById('vector-modal-handle-fields');
    const guideFields = document.getElementById('vector-modal-guide-fields');
    const parallelFields = document.getElementById('vector-modal-parallel-fields');
    const moveFields = document.getElementById('vector-modal-move-fields');
    const cornerFields = document.getElementById('vector-modal-corner-fields');
    const genericFields = document.getElementById('vector-modal-generic-fields');
    const holeFields = document.getElementById('vector-modal-hole-fields');
    const boxFields = document.getElementById('vector-modal-box-fields');
    const dimFields = document.getElementById('vector-modal-dim-fields');
    const scaleFields = document.getElementById('vector-modal-scale-fields');
    const modalTitle = document.getElementById('vector-modal-title');

    if (modal && lineFields && circleFields && handleFields && holeFields) {
      const hideAllModalFields = () => {
        lineFields.hidden = true;
        if (penFields) penFields.hidden = true;
        if (fillFields) fillFields.hidden = true;
        if (strokeFields) strokeFields.hidden = true;
        if (selectFields) selectFields.hidden = true;
        if (mirrorFields) mirrorFields.hidden = true;
        if (arrayFields) arrayFields.hidden = true;
        if (groupFields) groupFields.hidden = true;
        if (rectFields) rectFields.hidden = true;
        circleFields.hidden = true;
        handleFields.hidden = true;
        if (guideFields) guideFields.hidden = true;
        if (parallelFields) parallelFields.hidden = true;
        if (moveFields) moveFields.hidden = true;
        if (cornerFields) cornerFields.hidden = true;
        if (genericFields) genericFields.hidden = true;
        holeFields.hidden = true;
        if (boxFields) boxFields.hidden = true;
        if (dimFields) dimFields.hidden = true;
        if (scaleFields) scaleFields.hidden = true;
      };
      hideAllModalFields();
      if (vectorTool === 'line') {
        modal.hidden = false;
        modalTitle.textContent = 'Línea';
        lineFields.hidden = false;
      } else if (vectorTool === 'pen') {
        modal.hidden = false;
        modalTitle.textContent = 'Pluma Bézier';
        if (penFields) penFields.hidden = false;
      } else if (vectorTool === 'fill') {
        modal.hidden = false;
        modalTitle.textContent = 'Fill · Relleno';
        if (fillFields) fillFields.hidden = false;
      } else if (vectorTool === 'stroke') {
        modal.hidden = false;
        modalTitle.textContent = 'Trazo · Color';
        if (strokeFields) strokeFields.hidden = false;
      } else if (vectorTool === 'mirror') {
        modal.hidden = false;
        modalTitle.textContent = 'Espejo / Array';
        if (mirrorFields) mirrorFields.hidden = false;
      } else if (vectorTool === 'array') {
        modal.hidden = false;
        modalTitle.textContent = 'Array · Girar y copiar';
        if (arrayFields) arrayFields.hidden = false;
      } else if (vectorTool === 'group') {
        modal.hidden = false;
        modalTitle.textContent = 'Grupo (Ctrl+G)';
        if (groupFields) groupFields.hidden = false;
      } else if (vectorTool === 'rect') {
        modal.hidden = false;
        modalTitle.textContent = 'Rectángulo';
        if (rectFields) rectFields.hidden = false;
      } else if (vectorTool === 'circle') {
        modal.hidden = false;
        modalTitle.textContent = 'Círculo';
        circleFields.hidden = false;
      } else if (vectorTool === 'handle') {
        modal.hidden = false;
        modalTitle.textContent = 'Asa';
        handleFields.hidden = false;
      } else if (vectorTool === 'guide') {
        modal.hidden = false;
        modalTitle.textContent = 'Guía infinita';
        if (guideFields) guideFields.hidden = false;
      } else if (vectorTool === 'move') {
        modal.hidden = false;
        modalTitle.textContent = 'Mover (G)';
        if (moveFields) moveFields.hidden = false;
        updateMoveLockedUI();
      } else if (vectorTool === 'parallel') {
        modal.hidden = false;
        modalTitle.textContent = 'Paralelo (P)';
        if (parallelFields) parallelFields.hidden = false;
        updateParallelLockedUI();
      } else if (vectorTool === 'chamfer' || vectorTool === 'fillet') {
        modal.hidden = false;
        modalTitle.textContent = vectorTool === 'chamfer' ? 'Chaflán' : 'Radio';
        if (cornerFields) {
          cornerFields.hidden = false;
          const lbl = document.getElementById('vector-corner-value-label');
          if (lbl && lbl.firstChild) lbl.firstChild.textContent = vectorTool === 'chamfer' ? 'Distancia (mm) ' : 'Radio (mm) ';
          const cv = document.getElementById('vector-corner-value');
          const vv = document.getElementById('vector-value');
          if (cv && vv && document.activeElement !== cv) cv.value = vv.value;
        }
      } else if (['smart-trim', 'intersect', 'extend', 'trim', 'erase', 'erase-partial'].includes(vectorTool)) {
        modal.hidden = false;
        const titles = {
          'smart-trim': 'Trim (T)',
          intersect: 'Intersección (I)',
          extend: 'Extender (F)',
          trim: 'Contraer',
          erase: 'Borrar (B)',
          'erase-partial': 'Borrado parcial'
        };
        const hints = {
          'smart-trim': 'Atajo T o clic: borra el vector más cercano o solo el tramo entre cruces más próximo al cursor. Esc/Espacio: soltar.',
          intersect: 'Atajo I: haz clic cerca del primer trazo y luego cerca del segundo; ambos se prolongarán hasta encontrarse.',
          extend: 'Atajo F o clic: prolonga el extremo más cercano de la línea hasta colisionar sin reducir nada.',
          trim: 'Pulsa cerca del extremo de una línea para contraerlo hasta la primera intersección.',
          erase: 'Atajo B: haz clic sobre una línea/guía o arrastra un rectángulo para borrar todas las líneas cruzadas.',
          'erase-partial': 'Arrastra un rectángulo para borrar solo el tramo de líneas que quede dentro.'
        };
        modalTitle.textContent = titles[vectorTool];
        if (genericFields) {
          genericFields.hidden = false;
          const gh = document.getElementById('vector-generic-hint');
          if (gh) gh.textContent = hints[vectorTool];
        }
      } else if (vectorTool === 'scale') {
        modal.hidden = false;
        modalTitle.textContent = 'Escalar';
        if (scaleFields) scaleFields.hidden = false;
      } else if (vectorTool === 'dimension' || (sel?.type === 'dimension' && sel?.arrow)) {
        modal.hidden = false;
        modalTitle.textContent = 'Acotar (X / Y)';
        if (dimFields) {
          dimFields.hidden = false;
          if (sel?.type === 'dimension' && sel?.arrow) {
            const code = ['L', 'W', 'H'].includes(sel.arrow.lineName) ? sel.arrow.lineName : 'Libre';
            state.activeDimType = code;
          }
          const curType = state.activeDimType || 'L';
          ['l', 'w', 'h', 'free'].forEach(k => {
            const code = k === 'free' ? 'Libre' : k.toUpperCase();
            const btn = document.getElementById('vector-btn-dim-type-' + k);
            if (btn && btn.classList) btn.classList.toggle('active', code === curType);
          });
          const badge = document.getElementById('vector-dim-val-badge');
          if (sel?.type === 'dimension' && sel?.arrow) {
            const nameStr = sel.arrow.lineName ? ` [${sel.arrow.lineName}]` : '';
            if (badge) badge.textContent = `Cota: ${(DielineEngine.measureDimensionArrow(sel.arrow)).toFixed(1)} mm${nameStr}`;
          }
        }
      } else if (vectorTool === 'select' && sel?.type === 'hole' && hole) {
        modal.hidden = false;
        modalTitle.textContent = 'Asa / Agujero';
        holeFields.hidden = false;
        const b = vectorBounds(hole);
        document.getElementById('vector-modal-hole-w').value = (b.maxX - b.minX).toFixed(1);
        document.getElementById('vector-modal-hole-h').value = (b.maxY - b.minY).toFixed(1);
        document.getElementById('vector-hole-dx').value = 0;
        document.getElementById('vector-hole-dy').value = 0;
      } else if (vectorTool === 'select' && sel?.type === 'multi' && sel?.items?.length) {
        modal.hidden = false;
        modalTitle.textContent = 'Mover / Copiar (Shift + M)';
        if (boxFields) boxFields.hidden = false;
        const badge = document.getElementById('vector-box-count-badge');
        if (badge) badge.textContent = `${sel.items.length} trazos seleccionados`;
      } else if (vectorTool === 'select' && (selectBoxMode || sel?.type === 'line' || sel?.type === 'guide')) {
        modal.hidden = false;
        modalTitle.textContent = selectBoxMode ? 'Seleccionar · Rectángulo (S)' : 'Seleccionar';
        if (selectFields) {
          selectFields.hidden = false;
          const chk = document.getElementById('vector-select-same-color');
          if (chk) chk.checked = Boolean(selectSameColor);
        } else if (genericFields) {
          genericFields.hidden = false;
          const gh = document.getElementById('vector-generic-hint');
          if (gh) gh.textContent = 'Clic: trazo más cercano · Shift+clic: añadir trazos · S: rectángulo (2ª S: mismo color) · R: magenta · Supr: borrar.';
        }
      } else {
        modal.hidden = true;
      }
    }
    render2FDieline();
  }
  function vectorWorldPoint(e,canvas,snapping=false) {
    const rect=canvas.getBoundingClientRect(),ratio=canvas.width/rect.width,tf=get2DTransform(canvas,getCanvasBounds(state.dieline));
    const p={x:tf.toWorldX((e.clientX-rect.left)*ratio),y:tf.toWorldY((e.clientY-rect.top)*ratio)};
    return snapping?VectorCAD.snap(state.dieline,p,12*ratio/tf.scale):p;
  }
  function zoom2D(factor,event) {
    if(!state.dieline)return;
    const canvas=document.getElementById('canvas-2d'),rect=canvas.getBoundingClientRect(),ratio=canvas.width/rect.width;
    const before=get2DTransform(canvas,getCanvasBounds(state.dieline)),line=vectorLine();
    let focus,selected=false;
    if(line){focus={x:(line.x1+line.x2)/2,y:(line.y1+line.y2)/2};selected=true;}
    else if(vectorSelection?.type==='hole') {const hole=state.dieline.faces[vectorSelection.face]?.holes?.[vectorSelection.index];if(hole){const b=vectorBounds(hole);focus={x:(b.minX+b.maxX)/2,y:(b.minY+b.maxY)/2};selected=true;}}
    else if(!vectorEditing&&state.selectedFaceId!==null) {const face=state.dieline.faces.find(f=>f.id===state.selectedFaceId);if(face){focus=face.centroid||{x:(face.bounds.minX+face.bounds.maxX)/2,y:(face.bounds.minY+face.bounds.maxY)/2};selected=true;}}
    if(!focus)focus=event?vectorWorldPoint(event,canvas):{x:before.toWorldX(before.centerX),y:before.toWorldY(before.centerY)};
    const screen={x:selected?before.centerX:before.toScreenX(focus.x),y:selected?before.centerY:before.toScreenY(focus.y)};
    state.view2D.zoom=Math.max(0.15,Math.min(24,state.view2D.zoom*factor));
    const after=get2DTransform(canvas,getCanvasBounds(state.dieline));
    state.view2D.panX+=(screen.x-after.toScreenX(focus.x))/ratio;
    state.view2D.panY+=(screen.y-after.toScreenY(focus.y))/ratio;
    render2FDieline();
  }
  function setVectorTool(tool) {
    if (tool && tool !== 'select') lastUsedVectorTool = tool;
    vectorTool=tool;vectorDraft=null;vectorPointer=null;state.toolMode='select';
    state.artworkEditing=false;artworkDrag=null;
    const help={
      select:'Selecciona trazos arrastrando un rectángulo o pulsa sobre una línea, guía o cota. Mayús: ortogonal. Supr: borrar.',
      move:'Mover (G): pulsa G sobre el canvas o haz clic para agarrar el vector más cercano. Clic para depositar libre, o escribe una cifra + Enter para mover ortogonalmente.',
      dimension:'Acotar: pulsa el inicio y el final de la cota. Solo en línea recta ortogonal (X o Y) con imanes a vectores rectos.',
      line:'Pulsa el inicio y después el final de la línea (o indica longitud fija). Mayús: ortogonal.',
      pen:'Pluma Bézier: clic para vértice, clic y arrastrar para sacar manejadores de curva. Arrastra cualquier manejador visible para ajustarlo.',
      fill:'Haz clic dentro de cualquier figura cerrada para rellenarla de color. Alt+clic quita el relleno.',
      stroke:'Haz clic sobre cualquier trazo o grupo para cambiarle el color. Alt+clic restaura su color original.',
      mirror:'Espejo / Array: haz clic en la línea o guía que servirá de eje de simetría.',
      array:'Array: haz clic en el centro de giro; mueve el ratón y haz clic para soltar, o escribe los grados y número de copias.',
      group:'Grupo: selecciona varios trazos y pulsa Ctrl+G para agrupar o Ctrl+Shift+G para desagrupar.',
      rect:'Pulsa dos esquinas para dibujar un rectángulo a mano, o indica ancho y alto exactos. Mayús: cuadrado.',
      circle:'Pulsa el centro y el borde para dibujar un círculo a mano, o indica un radio/diámetro exacto.',
      handle:'Pulsa dos esquinas para dibujar un asa a mano, o indica ancho y alto exactos.',
      guide:'Haz clic en el lienzo para colocar una línea guía infinita horizontal, vertical o con ángulo.',
      parallel:'Haz clic cerca de cualquier línea, curva o guía, indica la distancia y pulsa Enter. Ctrl+Shift+S fija la distancia.',
      'smart-trim':'Trim (T): borra el vector más cercano o solo el tramo entre cruces más próximo al cursor.',
      intersect:'Intersección (I): haz clic cerca de un trazo abierto y luego cerca de otro para prolongarlos hasta encontrarse.',
      extend:'Pulsa cerca del extremo que quieres extender hasta el siguiente trazo (Atajo: F).',
      trim:'Pulsa cerca del extremo que quieres contraer hasta la primera intersección interior.',
      chamfer:'Introduce la distancia y pulsa las dos líneas que forman la esquina.',
      fillet:'Introduce el radio y pulsa las dos líneas que forman la esquina.',
      scale:'Elige un origen en el lienzo (opcional) y escribe el factor de multiplicación.',
      erase:'Arrastra un rectángulo para borrar todas las líneas cruzadas por él.',
      'erase-partial':'Arrastra un rectángulo para borrar solo la parte de las líneas que queda dentro.'
    };
    for(const key of Object.keys(help)) {
      const btn = document.getElementById('vector-tool-'+key);
      if (btn) btn.classList.toggle('active', tool===key);
    }
    document.getElementById('vector-help').textContent=help[tool]+' Mayús: ortogonal / desplazar · Esc: cancelar.';
    document.getElementById('vector-value-label').hidden=!['chamfer','fillet'].includes(tool);
    if (tool === 'dimension') {
      selectDimType(state.activeDimType || 'L');
    }
    vectorRefreshControls();
  }
  function computeMoveDelta(origin, cursor, fixedDist, forceOrtho = false) {
    const rawDx = (cursor?.x ?? origin.x) - origin.x;
    const rawDy = (cursor?.y ?? origin.y) - origin.y;
    if (fixedDist !== null && fixedDist !== undefined && Number.isFinite(fixedDist) && fixedDist > 0) {
      if (Math.abs(rawDx) >= Math.abs(rawDy)) {
        return { dx: (rawDx >= 0 ? 1 : -1) * fixedDist, dy: 0, orthoAxis: 'x' };
      }
      return { dx: 0, dy: (rawDy >= 0 ? 1 : -1) * fixedDist, orthoAxis: 'y' };
    }
    if (forceOrtho) {
      if (Math.abs(rawDx) >= Math.abs(rawDy)) {
        return { dx: rawDx, dy: 0, orthoAxis: 'x' };
      }
      return { dx: 0, dy: rawDy, orthoAxis: 'y' };
    }
    return { dx: rawDx, dy: rawDy, orthoAxis: null };
  }
  function computeMoveEndpointTarget(draft, cursorPt, typedDist = null, forceOrtho = false) {
    const fixedPt = draft.fixedPt;
    const origEnd = draft.endPt;
    const cur = cursorPt || origEnd;
    if (draft.moveMode === 'slide') {
      const vx = origEnd.x - fixedPt.x;
      const vy = origEnd.y - fixedPt.y;
      const origLen = Math.hypot(vx, vy) || 1;
      const ux = vx / origLen;
      const uy = vy / origLen;
      let newLen;
      if (typedDist !== null && Number.isFinite(typedDist) && typedDist > 0) {
        const dot = (cur.x - origEnd.x) * ux + (cur.y - origEnd.y) * uy;
        const sign = dot < -0.5 ? -1 : 1;
        newLen = Math.max(0.1, origLen + sign * typedDist);
      } else {
        const proj = (cur.x - fixedPt.x) * ux + (cur.y - fixedPt.y) * uy;
        newLen = Math.max(0.1, proj);
      }
      const newEnd = { x: fixedPt.x + ux * newLen, y: fixedPt.y + uy * newLen };
      return { fixedPt, origEnd, newEnd, ux, uy, origLen, newLen, deltaLen: newLen - origLen };
    }
    // Modo 'endpoint' (G×2): mueve solo el extremo más cercano dejando fijo el otro extremo
    let newEnd;
    if (typedDist !== null && Number.isFinite(typedDist) && typedDist > 0) {
      const { dx, dy } = computeMoveDelta(origEnd, cur, typedDist, forceOrtho);
      newEnd = { x: origEnd.x + dx, y: origEnd.y + dy };
    } else if (forceOrtho) {
      const dx = cur.x - fixedPt.x;
      const dy = cur.y - fixedPt.y;
      newEnd = Math.abs(dx) >= Math.abs(dy)
        ? { x: cur.x, y: fixedPt.y }
        : { x: fixedPt.x, y: cur.y };
    } else {
      newEnd = { x: cur.x, y: cur.y };
    }
    const newLen = Math.hypot(newEnd.x - fixedPt.x, newEnd.y - fixedPt.y);
    const angleDeg = ((Math.atan2(-(newEnd.y - fixedPt.y), newEnd.x - fixedPt.x) * 180 / Math.PI) + 360) % 360;
    return { fixedPt, origEnd, newEnd, newLen, angleDeg };
  }
  function startMoveAtPoint(pt) {
    if (!state.dieline || !pt) return false;
    // Si hay una selección múltiple (>1 trazo), agarrar y mover toda la selección completa
    if (vectorSelection?.type === 'multi' && Array.isArray(vectorSelection.items) && vectorSelection.items.length > 1) {
      const moveItems = vectorSelection.items
        .map(it => ({ kind: it.kind || 'cut', index: it.index }))
        .filter(it => Boolean(VectorCAD.get(state.dieline, it)));
      if (moveItems.length > 1) {
        vectorDraft = {
          moveRef: { type: 'multi', items: moveItems },
          moveItems,
          origin: { x: pt.x, y: pt.y },
          lastCursor: { x: pt.x, y: pt.y },
          moveMode: 'whole',
          endKey: null,
          endPt: null,
          fixedPt: null
        };
        vectorPointer = pt;
        const distInp = document.getElementById('vector-move-dist');
        if (distInp && !(moveCopyRepeatDist > 0)) distInp.value = '';
        vectorRefreshControls();
        vectorMessage(moveCopyRepeatDist > 0
          ? `Selección agarrada (${moveItems.length} trazos · Copiar ${moveCopyRepeatDist} mm activo). Mueve el ratón y haz clic.`
          : `Selección agarrada (${moveItems.length} trazos). Clic: deposita libre (Shift: ortogonal) · Cifra + Enter: distancia · Ctrl+Shift+S: copiar.`);
        return true;
      }
    }
    const ref = VectorCAD.findNearestReference(state.dieline, pt);
    if (!ref) {
      vectorMessage('No hay ningún vector o guía cerca para mover.');
      return false;
    }
    let endKey = null, endPt = null, fixedPt = null;
    if (ref.type !== 'guide') {
      const seg = VectorCAD.get(state.dieline, ref);
      if (seg) {
        const d1 = Math.hypot(pt.x - seg.x1, pt.y - seg.y1);
        const d2 = Math.hypot(pt.x - seg.x2, pt.y - seg.y2);
        endKey = d1 <= d2 ? 'a' : 'b';
        endPt = endKey === 'a' ? { x: seg.x1, y: seg.y1 } : { x: seg.x2, y: seg.y2 };
        fixedPt = endKey === 'a' ? { x: seg.x2, y: seg.y2 } : { x: seg.x1, y: seg.y1 };
      }
    }
    vectorDraft = {
      moveRef: ref,
      origin: { x: pt.x, y: pt.y },
      lastCursor: { x: pt.x, y: pt.y },
      moveMode: 'whole',
      endKey,
      endPt,
      fixedPt
    };
    vectorPointer = pt;
    const distInp = document.getElementById('vector-move-dist');
    if (distInp && !(moveCopyRepeatDist > 0)) distInp.value = '';
    vectorRefreshControls();
    vectorMessage(moveCopyRepeatDist > 0
      ? `Vector agarrado (Copiar ${moveCopyRepeatDist} mm activo). Mueve el ratón en la dirección deseada y haz clic.`
      : 'Vector agarrado (G×1: todo · G×2: extremo · G×3: prolongar en su ángulo). Clic: depositar · Cifra + Enter: distancia.');
    return true;
  }
  function cycleMoveMode() {
    if (!vectorDraft?.moveRef) return false;
    if (vectorDraft.moveRef.type === 'multi') {
      vectorMessage('Con varios trazos seleccionados, Mover desplaza toda la selección en bloque.');
      return false;
    }
    if (vectorDraft.moveRef.type === 'guide' || !vectorDraft.endKey) {
      vectorMessage('Las guías infinitas solo se desplazan completas.');
      return false;
    }
    const curMode = vectorDraft.moveMode || 'whole';
    if (curMode === 'whole') {
      vectorDraft.moveMode = 'endpoint';
      vectorMessage('Mover extremo (G×2): mueve solo el extremo más cercano dejando fijo el opuesto. Pulsa G otra vez para prolongar en su ángulo.');
    } else if (curMode === 'endpoint') {
      vectorDraft.moveMode = 'slide';
      vectorMessage('Prolongar trazo (G×3): alarga o acorta por el extremo más cercano sin cambiar su ángulo. Clic o cifra + Enter.');
    } else {
      vectorDraft.moveMode = 'whole';
      vectorMessage('Mover trazo completo (G×1).');
    }
    scheduleRender2D(false);
    return true;
  }
  function applyActiveMove(clickPt = null, isCopyOverride = null, forceOrtho = false) {
    if (!state.dieline || !vectorDraft?.moveRef) return false;
    const typedDist = parseOptionalPositive('vector-move-dist');
    const cursor = clickPt || vectorDraft.lastCursor || vectorPointer || lastCanvas2DMouse;
    const mode = vectorDraft.moveMode || 'whole';

    if ((mode === 'endpoint' || mode === 'slide') && vectorDraft.endKey && vectorDraft.fixedPt && vectorDraft.endPt) {
      const target = computeMoveEndpointTarget(vectorDraft, cursor, typedDist, forceOrtho);
      if (Math.hypot(target.newEnd.x - vectorDraft.endPt.x, target.newEnd.y - vectorDraft.endPt.y) < 1e-4) {
        vectorDraft = null;
        const distInp = document.getElementById('vector-move-dist');
        if (distInp && !(moveCopyRepeatDist > 0)) distInp.value = '';
        render2FDieline();
        return false;
      }
      try {
        const res = VectorCAD.moveSegmentEndpoint(state.dieline, vectorDraft.moveRef, vectorDraft.endKey, target.newEnd);
        vectorDraft = null;
        vectorSelection = null;
        const distInp = document.getElementById('vector-move-dist');
        if (distInp) {
          if (!(moveCopyRepeatDist > 0)) distInp.value = '';
          if (document.activeElement === distInp && typeof distInp.blur === 'function') distInp.blur();
        }
        commitVectorEdit(res.model);
        if (mode === 'slide') {
          const signStr = target.deltaLen >= 0 ? '+' : '';
          vectorMessage(`Trazo prolongado ${signStr}${target.deltaLen.toFixed(1)} mm (longitud: ${target.newLen.toFixed(1)} mm, ángulo conservado).`);
        } else {
          vectorMessage(`Extremo desplazado (longitud: ${target.newLen.toFixed(1)} mm · ${target.angleDeg.toFixed(1)}°).`);
        }
        return true;
      } catch (err) {
        vectorMessage(err.message || String(err));
        return false;
      }
    }

    const isCopy = isCopyOverride !== null ? Boolean(isCopyOverride) : Boolean(moveCopyRepeatDist !== null && moveCopyRepeatDist > 0);
    const activeDist = typedDist || (moveCopyRepeatDist > 0 ? moveCopyRepeatDist : null);
    const { dx, dy, orthoAxis } = computeMoveDelta(vectorDraft.origin, cursor, activeDist, forceOrtho);
    const movedDist = Math.hypot(dx, dy);
    if (movedDist < 1e-4) {
      vectorDraft = null;
      const distInp = document.getElementById('vector-move-dist');
      if (distInp && !(moveCopyRepeatDist > 0)) distInp.value = '';
      render2FDieline();
      return false;
    }
    lastMoveDist = +movedDist.toFixed(2);
    const isMultiMove = vectorDraft.moveRef.type === 'multi' && Array.isArray(vectorDraft.moveItems) && vectorDraft.moveItems.length > 0;
    const movedCount = isMultiMove ? vectorDraft.moveItems.length : 1;
    const res = isMultiMove
      ? {
          model: isCopy
            ? VectorCAD.copySegments(state.dieline, vectorDraft.moveItems, dx, dy)
            : VectorCAD.moveSegments(state.dieline, vectorDraft.moveItems, dx, dy),
          entityType: 'multi'
        }
      : (isCopy
          ? VectorCAD.copyReference(state.dieline, vectorDraft.moveRef, dx, dy)
          : VectorCAD.moveReference(state.dieline, vectorDraft.moveRef, dx, dy));
    vectorDraft = null;
    vectorSelection = null;
    const distInp = document.getElementById('vector-move-dist');
    if (distInp) {
      if (!(moveCopyRepeatDist > 0)) distInp.value = '';
      if (document.activeElement === distInp && typeof distInp.blur === 'function') distInp.blur();
    }
    if (res.entityType === 'guide') {
      recordUndoState();
      state.dieline = res.model;
      markModelModified();
      vectorRefreshControls();
    } else {
      commitVectorEdit(res.model);
    }
    const verb = isCopy ? (isMultiMove ? 'copiados' : 'copiado') : (isMultiMove ? 'desplazados' : 'desplazado');
    const subject = isMultiMove ? `${movedCount} trazos` : 'Vector';
    vectorMessage(orthoAxis
      ? `${subject} ${verb} ${movedDist.toFixed(1)} mm (${orthoAxis === 'x' ? 'horizontal' : 'vertical'}).`
      : `${subject} ${verb} ΔX: ${dx.toFixed(1)} mm, ΔY: ${(-dy).toFixed(1)} mm.`);
    return true;
  }
  function applySmartTrimAtPoint(pt) {
    return applyCutSpanAtPoint(pt);
  }
  function applyCutSpanAtPoint(pt) {
    if (!state.dieline || !pt) return false;
    try {
      const res = VectorCAD.eraseSegmentSpan(state.dieline, pt);
      vectorSelection = null;
      if (res.entityType === 'guide') {
        recordUndoState();
        state.dieline = res.model;
        markModelModified();
        vectorRefreshControls();
        vectorMessage('Trim (T): guía eliminada.');
      } else {
        commitVectorEdit(res.model);
        vectorMessage(res.partial ? 'Trim (T): tramo entre cruces eliminado.' : 'Trim (T): vector completo eliminado.');
      }
      return true;
    } catch (err) {
      vectorMessage(err.message || String(err));
      return false;
    }
  }

  function getArrayTargetItems() {
    if (!state.dieline) return null;
    if (vectorSelection?.type === 'multi' && vectorSelection.items?.length) {
      return vectorSelection.items.map(it => ({ kind: it.kind || 'cut', index: it.index }));
    }
    if (vectorSelection?.type === 'line') {
      const segs = VectorCAD.getReferenceSegments(state.dieline, vectorSelection);
      if (segs.length > 1 && segs[0]?.vectorGroup) {
        const grp = segs[0].vectorGroup;
        const out = [];
        for (const k of ['cut', 'fold']) {
          (k === 'fold' ? state.dieline.foldSegments : state.dieline.cutSegments).forEach((s, idx) => {
            if (s.vectorGroup === grp) out.push({ kind: k, index: idx });
          });
        }
        if (out.length) return out;
      }
      return [{ kind: vectorSelection.kind || 'cut', index: vectorSelection.index }];
    }
    return null;
  }
  function getArrayPreviewSegments(model, items) {
    if (!model) return [];
    if (Array.isArray(items) && items.length) {
      const out = [];
      for (const it of items) {
        const seg = (it.kind === 'fold' ? model.foldSegments : model.cutSegments)?.[it.index];
        if (seg) out.push(seg);
      }
      return out;
    }
    return [...(model.cutSegments || []), ...(model.foldSegments || [])];
  }
  function getArrayAngleSnapStep(ctrlHeld, shiftHeld) {
    if (ctrlHeld) return 5;
    if (shiftHeld) return 1;
    return 0;
  }
  function computeArrayLiveAngle(center, items, pointerPt, snapStepDeg = 0) {
    if (!center || !pointerPt) return 0;
    const segs = getArrayPreviewSegments(state.dieline, items);
    let sx = 0, sy = 0, n = 0;
    for (const s of segs) {
      sx += s.x1 + s.x2;
      sy += s.y1 + s.y2;
      n += 2;
    }
    let refRad = 0;
    if (n > 0) {
      const cx = sx / n, cy = sy / n;
      if (Math.hypot(cx - center.x, cy - center.y) > 0.5) {
        refRad = Math.atan2(-(cy - center.y), cx - center.x);
      }
    }
    const curRad = Math.atan2(-(pointerPt.y - center.y), pointerPt.x - center.x);
    let deg = (curRad - refRad) * 180 / Math.PI;
    while (deg > 180) deg -= 360;
    while (deg <= -180) deg += 360;
    const step = Number(snapStepDeg) || 0;
    if (step > 0) deg = Math.round(deg / step) * step;
    return +deg.toFixed(2);
  }
  function applyActiveArray(overrideAngleDeg = null) {
    if (!state.dieline || !vectorDraft?.arrayCenter) {
      vectorMessage('Primero haz clic en el lienzo para fijar el centro de giro.');
      return false;
    }
    const typedDeg = parseOptionalFinite('vector-array-angle');
    const snapStep = getArrayAngleSnapStep(moveCtrlHeld, moveShiftHeld);
    const angleDeg = overrideAngleDeg !== null
      ? overrideAngleDeg
      : (typedDeg !== null ? typedDeg : (vectorPointer ? computeArrayLiveAngle(vectorDraft.arrayCenter, vectorDraft.arrayItems, vectorPointer, snapStep) : null));
    if (angleDeg === null || !Number.isFinite(angleDeg) || Math.abs(angleDeg) < 1e-4) {
      vectorMessage('Mueve el ratón o escribe un ángulo distinto de 0°.');
      return false;
    }
    const copies = Math.max(1, Math.min(360, Math.round(Number(document.getElementById('vector-array-count')?.value) || 1)));
    try {
      const next = VectorCAD.rotateArraySegments(state.dieline, vectorDraft.arrayItems, vectorDraft.arrayCenter, angleDeg, copies);
      vectorDraft = null;
      vectorSelection = null;
      document.getElementById('vector-array-angle')?.blur?.();
      commitVectorEdit(next);
      vectorMessage(`Array aplicado: ${copies} copia(s) cada ${Number(angleDeg).toFixed(1)}°.`);
      return true;
    } catch (err) {
      vectorMessage(err.message || String(err));
      return false;
    }
  }

  function vectorCanvasClick(e) {
    if(!state.dieline)return;
    const canvas=e.currentTarget||document.getElementById('canvas-2d');
    if(!canvas)return;
    let p=vectorWorldPoint(e,canvas,true),raw=vectorWorldPoint(e,canvas);
    const rect=canvas.getBoundingClientRect(),tf=get2DTransform(canvas,getCanvasBounds(state.dieline));
    const hitTol=10*canvas.width/rect.width/tf.scale;
    const hit=VectorCAD.hit(state.dieline,raw,hitTol);
    const guideHit=VectorCAD.hitGuide(state.dieline,raw,hitTol);
    const kind=document.getElementById('vector-kind').value==='fold'?'fold':'cut';

    // Shift key orthogonal constraint for line / square constraint for rect
    if (vectorDraft?.point && (e.shiftKey || vectorPointer?._orthogonal)) {
      const dx = p.x - vectorDraft.point.x, dy = p.y - vectorDraft.point.y;
      if (vectorTool === 'rect') {
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        p = {
          ...p,
          x: vectorDraft.point.x + (dx >= 0 ? side : -side),
          y: vectorDraft.point.y + (dy >= 0 ? side : -side)
        };
      } else {
        if (Math.abs(dx) >= Math.abs(dy)) p = { ...p, y: vectorDraft.point.y };
        else p = { ...p, x: vectorDraft.point.x };
      }
    }

    try {
      if (vectorTool === 'dimension') {
        const dimType = state.activeDimType || 'L';
        if (!vectorDraft) {
          vectorDraft = { point: p };
          vectorPointer = p;
          vectorMessage(`Extremo inicial fijado para cota ${dimType}. Pulsa el extremo final (ortogonal en X o Y).`);
          render2FDieline();
          return;
        }
        let endP = p;
        const dx = endP.x - vectorDraft.point.x;
        const dy = endP.y - vectorDraft.point.y;
        if (Math.abs(dx) >= Math.abs(dy)) {
          endP = { x: endP.x, y: vectorDraft.point.y };
        } else {
          endP = { x: vectorDraft.point.x, y: endP.y };
        }
        const len = Math.hypot(endP.x - vectorDraft.point.x, endP.y - vectorDraft.point.y);
        if (len < 0.5) {
          vectorMessage('La cota es demasiado pequeña.');
          return;
        }
        recordUndoState();
        const isMain = ['L', 'W', 'H'].includes(dimType);
        const newArrow = {
          id: 'user_dim_' + Date.now() + '_' + Math.random().toString(36).slice(2),
          lineName: isMain ? dimType : 'Dim',
          lineLength: +len.toFixed(1),
          p1: { x: vectorDraft.point.x, y: vectorDraft.point.y },
          p2: { x: endP.x, y: endP.y },
          tpointer: {
            x: (vectorDraft.point.x + endP.x) * 0.5,
            y: (vectorDraft.point.y + endP.y) * 0.5,
            value: (isMain ? `${dimType}=` : '') + len.toFixed(1) + ' mm'
          },
          isUserCreated: true,
          isMain
        };
        if (!Array.isArray(state.dieline.sizeArrowData)) state.dieline.sizeArrowData = [];
        if (isMain) {
          state.dieline.sizeArrowData = state.dieline.sizeArrowData.filter(a => a.lineName !== dimType);
        }
        state.dieline.sizeArrowData.push(newArrow);

        // Actualizar la cifra que aparece en 'medidas personalizadas'
        if (dimType === 'L') {
          state.paramL = +len.toFixed(1);
          const lInp = document.getElementById('input-length');
          if (lInp) lInp.value = state.paramL;
        } else if (dimType === 'W') {
          state.paramW = +len.toFixed(1);
          const wInp = document.getElementById('input-width');
          if (wInp) wInp.value = state.paramW;
        } else if (dimType === 'H') {
          state.paramH = +len.toFixed(1);
          const hInp = document.getElementById('input-height');
          if (hInp) hInp.value = state.paramH;
        }

        vectorDraft = null;
        persistDimensionAnchors();
        vectorSelection = { type: 'dimension', arrow: newArrow };
        selectDimType(dimType);
        render2FDieline();
        vectorMessage(`Cota ${dimType} (${len.toFixed(1)} mm) trazada y actualizada en Medidas.`);
        return;
      }
      if (vectorTool === 'smart-trim') {
        applyCutSpanAtPoint(raw);
        return;
      }
      if (vectorTool === 'move') {
        if (!vectorDraft?.moveRef) {
          startMoveAtPoint(raw);
          return;
        }
        applyActiveMove(p, null, Boolean(e.shiftKey));
        return;
      }
      if (vectorTool === 'stroke') {
        const ref = hit || (() => {
          const nr = VectorCAD.findNearestReference(state.dieline, raw);
          return nr && nr.type !== 'guide' ? nr : null;
        })();
        if (!ref) {
          vectorMessage('Haz clic sobre un trazo para cambiarle el color.');
          return;
        }
        const color = e.altKey ? null : (document.getElementById('vector-stroke-color')?.value || '#facc15');
        const next = VectorCAD.setStrokeColor(state.dieline, ref, color);
        commitVectorEdit(next);
        vectorMessage(color ? `Color de trazo aplicado (${color}).` : 'Color de trazo restaurado.');
        return;
      }
      if (vectorTool === 'mirror') {
        const customAngle = parseOptionalFinite('vector-mirror-angle');
        let axisV;
        if (customAngle !== null) {
          const rad = customAngle * Math.PI / 180;
          axisV = { x: Math.cos(rad), y: -Math.sin(rad) };
        } else if (mirrorAxisOrientation === 'h') {
          axisV = { x: 1, y: 0 };
        } else {
          axisV = { x: 0, y: 1 };
        }
        const axisRef = { type: 'guide', p0: { x: p.x, y: p.y }, v: axisV };
        const isCopy = document.getElementById('vector-mirror-copy')?.checked !== false;
        const copies = Math.max(1, Math.min(50, Math.round(Number(document.getElementById('vector-mirror-count')?.value) || 1)));
        let selItems = null;
        if (vectorSelection?.type === 'multi' && vectorSelection.items?.length) {
          selItems = vectorSelection.items;
        } else if (vectorSelection?.type === 'line') {
          const segs = VectorCAD.getReferenceSegments(state.dieline, vectorSelection);
          if (segs.length > 1) {
            const grp = segs[0]?.vectorGroup;
            selItems = [];
            for (const k of ['cut', 'fold']) {
              (k === 'fold' ? state.dieline.foldSegments : state.dieline.cutSegments).forEach((s, idx) => {
                if (s.vectorGroup === grp) selItems.push({ s, kind: k, index: idx });
              });
            }
          } else {
            selItems = [{ kind: vectorSelection.kind || 'cut', index: vectorSelection.index }];
          }
        }
        const next = VectorCAD.mirrorSegments(state.dieline, selItems, axisRef, { isCopy, copies });
        vectorSelection = null;
        document.getElementById('vector-mirror-angle')?.blur?.();
        commitVectorEdit(next);
        vectorMessage(copies > 1
          ? `Array en espejo creado (${copies} copias).`
          : (isCopy ? 'Copia en espejo creada.' : 'Espejo aplicado sobre la selección.'));
        return;
      }
      if (vectorTool === 'array') {
        if (!vectorDraft?.arrayCenter) {
          const arrayItems = getArrayTargetItems();
          const segs = getArrayPreviewSegments(state.dieline, arrayItems);
          if (!segs.length) { vectorMessage('No hay trazos para girar y copiar.'); return; }
          vectorDraft = { arrayCenter: { x: p.x, y: p.y }, arrayItems };
          vectorMessage('Centro de giro fijado. Mueve el ratón y haz clic para soltar, o escribe los grados y copias + Enter.');
          render2FDieline();
          return;
        }
        const typedDeg = parseOptionalFinite('vector-array-angle');
        const snapStep = getArrayAngleSnapStep(Boolean(e.ctrlKey || moveCtrlHeld), Boolean(e.shiftKey || moveShiftHeld));
        const angleDeg = typedDeg !== null ? typedDeg : computeArrayLiveAngle(vectorDraft.arrayCenter, vectorDraft.arrayItems, p, snapStep);
        applyActiveArray(angleDeg);
        return;
      }
      if (vectorTool === 'group') {
        if (hit) {
          if (e.shiftKey) {
            const chain = VectorCAD.selectConnectedChain(state.dieline, hit);
            if (chain.items.length) {
              vectorSelection = { type: 'multi', box: chain.box, items: chain.items };
              vectorRefreshControls();
              vectorMessage(`${chain.items.length} trazos seleccionados. Pulsa Ctrl+G para agrupar.`);
              return;
            }
          }
          vectorSelection = hit;
          vectorRefreshControls();
        }
        return;
      }
      if (vectorTool === 'fill') {
        const region = findClosedRegionAtPoint(state.dieline, raw);
        if (!region) {
          vectorMessage('Haz clic dentro de una figura cerrada para rellenarla de color.');
          return;
        }
        recordUndoState();
        if (!Array.isArray(state.dieline.regionFills)) state.dieline.regionFills = [];
        // Quitar relleno previo en esa misma zona si existe
        state.dieline.regionFills = state.dieline.regionFills.filter(f =>
          !(Array.isArray(f.polygon) && f.polygon.length >= 3 && DielineEngine.pointInPolygon(raw, f.polygon) && !(f.holes || []).some(h => DielineEngine.pointInPolygon(raw, h)))
        );
        if (e.altKey) {
          markModelModified();
          render2FDieline();
          vectorMessage('Relleno eliminado de esa zona.');
          return;
        }
        const color = document.getElementById('vector-fill-color')?.value || '#38bdf8';
        const opPct = Number(document.getElementById('vector-fill-opacity')?.value);
        const opacity = Number.isFinite(opPct) ? Math.max(0.1, Math.min(1, opPct / 100)) : 0.8;
        state.dieline.regionFills.push({
          id: 'fill-' + Date.now() + '-' + Math.random().toString(36).slice(2),
          polygon: region.polygon.map(pt => ({ x: pt.x, y: pt.y })),
          holes: (region.holes || []).map(h => h.map(pt => ({ x: pt.x, y: pt.y }))),
          color,
          opacity
        });
        markModelModified();
        render2FDieline();
        vectorMessage(`Zona rellenada con color ${color}.`);
        return;
      }
      if (vectorTool === 'parallel') {
        // Modo Repetir distancia activo: cada clic crea un paralelo a la referencia más cercana
        if (parallelLockedDist !== null && parallelLockedDist > 0) {
          const ref = VectorCAD.findNearestReference(state.dieline, raw);
          if (!ref) {
            vectorMessage('No hay ninguna línea, círculo o guía de referencia en el lienzo.');
            return;
          }
          const res = VectorCAD.addParallelEntity(state.dieline, ref, raw, parallelLockedDist);
          vectorDraft = null; vectorSelection = null;
          lastParallelDist = parallelLockedDist;
          if (res.entityType === 'guide') {
            recordUndoState();
            state.dieline = res.model;
            markModelModified();
            vectorRefreshControls();
          } else {
            commitVectorEdit(res.model);
          }
          const typeLabel = res.entityType === 'circle' ? 'Círculo' : (res.entityType === 'segment' ? 'Línea' : 'Guía');
          vectorMessage(`${typeLabel} paralelo creado a ${parallelLockedDist} mm (Repetir distancia activo).`);
          return;
        }

        // Modo normal 2 clics: 1er clic captura el vector más cercano
        if (!vectorDraft?.parallelRef) {
          const ref = VectorCAD.findNearestReference(state.dieline, raw);
          if (!ref) {
            vectorMessage('No hay ninguna línea, círculo o guía de referencia en el lienzo.');
            return;
          }
          vectorDraft = { parallelRef: ref, sidePoint: { x: raw.x, y: raw.y } };
          vectorPointer = raw;
          vectorRefreshControls();
          vectorMessage('Referencia capturada. Mueve el ratón y haz 2º clic para colocar el paralelo, o pulsa Espacio para escribir la distancia.');
          return;
        }

        // 2º clic: crea el paralelo en la posición del ratón (o con la distancia escrita)
        const targetPt = raw;
        const typedDist = parseOptionalPositive('vector-parallel-dist');
        const dist = typedDist || VectorCAD.parallelDistanceToPoint(vectorDraft.parallelRef, targetPt);
        if (!(dist >= 0.1)) {
          vectorMessage('Mueve el ratón a una distancia mayor o pulsa Espacio para escribir la distancia.');
          return;
        }
        const res = VectorCAD.addParallelEntity(state.dieline, vectorDraft.parallelRef, targetPt, +dist.toFixed(3));
        lastParallelDist = +dist.toFixed(2);
        vectorDraft = null; vectorSelection = null;
        const distInp = document.getElementById('vector-parallel-dist');
        if (distInp) distInp.value = '';
        if (res.entityType === 'guide') {
          recordUndoState();
          state.dieline = res.model;
          markModelModified();
          vectorRefreshControls();
        } else {
          commitVectorEdit(res.model);
        }
        const typeLabel = res.entityType === 'circle' ? 'Círculo' : (res.entityType === 'segment' ? 'Línea' : 'Guía');
        vectorMessage(`${typeLabel} paralelo creado a ${lastParallelDist} mm. Pulsa Ctrl+Shift+S para repetir esta distancia.`);
        return;
      }
      if (vectorTool === 'guide') {
        const customAngle = parseOptionalFinite('vector-guide-angle');
        let model;
        let msg;
        if (customAngle !== null) {
          model = VectorCAD.addGuide(state.dieline, 'a', p, customAngle);
          msg = `Guía a ${customAngle}° colocada en (${p.x.toFixed(1)}, ${p.y.toFixed(1)}).`;
        } else {
          const pos = guideOrientation === 'h' ? p.y : p.x;
          model = VectorCAD.addGuide(state.dieline, guideOrientation, pos);
          msg = `Guía ${guideOrientation === 'h' ? 'horizontal (Y=' : 'vertical (X='}${pos.toFixed(1)} mm) colocada.`;
        }
        vectorDraft = null; vectorSelection = null;
        recordUndoState();
        state.dieline = model;
        markModelModified();
        vectorRefreshControls();
        vectorMessage(msg);
        return;
      }
      if (vectorTool === 'rect') {
        const fixedW = parseOptionalPositive('vector-rect-width');
        const fixedH = parseOptionalPositive('vector-rect-height');
        if (fixedW !== null && fixedH !== null) {
          const p1 = { x: p.x - fixedW / 2, y: p.y - fixedH / 2 };
          const p2 = { x: p.x + fixedW / 2, y: p.y + fixedH / 2 };
          const model = VectorCAD.rectangle(state.dieline, p1, p2, kind);
          vectorDraft = null; vectorSelection = null;
          commitVectorEdit(model);
          vectorMessage(`Rectángulo ${fixedW}×${fixedH} mm colocado.`);
          return;
        }
        if (!vectorDraft) {
          vectorDraft = { point: p };
          vectorPointer = p;
          vectorMessage('Esquina inicial fijada. Pulsa la esquina opuesta para completar el rectángulo.');
          render2FDieline();
          return;
        }
        const model = VectorCAD.rectangle(state.dieline, vectorDraft.point, p, kind);
        vectorDraft = null; vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage('Rectángulo trazado.');
        return;
      }
      if (vectorTool === 'handle') {
        const fixedW = parseOptionalPositive('vector-handle-width');
        const fixedH = parseOptionalPositive('vector-handle-height');
        const fixedR = parseOptionalPositive('vector-handle-radius');
        if (fixedW !== null && fixedH !== null) {
          const r = fixedR !== null ? fixedR : Math.min(8, fixedW * 0.25, fixedH * 0.25);
          const model = VectorCAD.handle(state.dieline, p, fixedW, fixedH, r, kind);
          vectorDraft = null; vectorSelection = null;
          commitVectorEdit(model);
          vectorMessage(`Asa ${fixedW}×${fixedH} mm colocada en (${p.x.toFixed(1)}, ${p.y.toFixed(1)}).`);
          return;
        }
        if (!vectorDraft) {
          vectorDraft = { point: p };
          vectorPointer = p;
          vectorMessage('Primera esquina del asa fijada. Pulsa la esquina opuesta para definir su tamaño.');
          render2FDieline();
          return;
        }
        const w = Math.abs(p.x - vectorDraft.point.x);
        const h = Math.abs(p.y - vectorDraft.point.y);
        const center = { x: (vectorDraft.point.x + p.x) / 2, y: (vectorDraft.point.y + p.y) / 2 };
        const r = fixedR !== null ? fixedR : Math.min(8, w * 0.25, h * 0.25);
        const model = VectorCAD.handle(state.dieline, center, w, h, r, kind);
        vectorDraft = null; vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage(`Asa ${w.toFixed(1)}×${h.toFixed(1)} mm trazada.`);
        return;
      }
      if (vectorTool === 'circle') {
        const presetRadius = parseOptionalPositive('vector-circle-radius');
        if (presetRadius !== null) {
          const model = VectorCAD.circle(state.dieline, p, presetRadius, kind);
          vectorDraft = null; vectorSelection = null;
          commitVectorEdit(model);
          vectorMessage(`Círculo R ${presetRadius} mm colocado en (${p.x.toFixed(1)}, ${p.y.toFixed(1)}).`);
          return;
        }
        if (!vectorDraft) {
          vectorDraft = { point: p };
          vectorPointer = p;
          vectorMessage('Centro del círculo fijado. Mueve el cursor y pulsa para definir el radio.');
          render2FDieline();
          return;
        }
        const radius = Math.hypot(p.x - vectorDraft.point.x, p.y - vectorDraft.point.y);
        const model = VectorCAD.circle(state.dieline, vectorDraft.point, radius, kind);
        vectorDraft = null; vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage(`Círculo R ${radius.toFixed(1)} mm trazado.`);
        return;
      }
      if (vectorTool === 'line') {
        const fixedLen = parseOptionalPositive('vector-line-len') || 0;
        const fixedAngle = parseOptionalFinite('vector-line-angle');
        if (!vectorDraft) {
          vectorDraft = { point: p };
          vectorPointer = p;
          vectorMessage('Pulsa el siguiente punto para continuar la línea (Esc para terminar). Mantén Mayús para ortogonal.');
          render2FDieline();
          return;
        }
        const endP = computeLineEndPoint(vectorDraft.point, p, fixedLen, fixedAngle);
        const model = VectorCAD.addLine(state.dieline, vectorDraft.point, endP, kind);
        // Encadenar automáticamente: el final de esta línea pasa a ser el inicio de la siguiente hasta pulsar Esc
        vectorDraft = { point: { x: endP.x, y: endP.y } };
        vectorPointer = { x: endP.x, y: endP.y };
        vectorSelection = null;
        // Longitud y ángulo son de un solo uso: limpiar tras trazar la línea
        const lenInp = document.getElementById('vector-line-len');
        const angInp = document.getElementById('vector-line-angle');
        if (lenInp) lenInp.value = '';
        if (angInp) angInp.value = '';
        commitVectorEdit(model);
        vectorMessage('Línea trazada. Pulsa el siguiente punto para continuar o Esc para terminar.');
        return;
      }
      if (vectorTool === 'select') {
        const arrowHit = hitTestArrow(state.dieline, raw, 12 * canvas.width / rect.width / tf.scale);
        if (arrowHit) {
          vectorSelection = { type: 'dimension', arrow: arrowHit };
          vectorRefreshControls();
          return;
        }
        // 1. Check if clicked inside a hole
        let foundHole = null;
        for (let f = 0; f < state.dieline.faces.length; f++) {
          const face = state.dieline.faces[f];
          for (let i = 0; i < (face.holes || []).length; i++) {
            if (vectorInside(raw, face.holes[i])) {
              foundHole = { type: 'hole', face: f, index: i };
              break;
            }
          }
          if (foundHole) break;
        }

        // 2. Check if clicked on any line of a hole
        if (!foundHole && hit) {
          const s = VectorCAD.get(state.dieline, hit);
          if (s) {
            const sameP = (p1, p2) => Math.hypot(p1.x - p2.x, p1.y - p2.y) < 0.1;
            for (let f = 0; f < state.dieline.faces.length; f++) {
              const face = state.dieline.faces[f];
              for (let i = 0; i < (face.holes || []).length; i++) {
                const hPoly = face.holes[i];
                if (hPoly.some(pt => sameP(pt, { x: s.x1, y: s.y1 })) && hPoly.some(pt => sameP(pt, { x: s.x2, y: s.y2 }))) {
                  foundHole = { type: 'hole', face: f, index: i };
                  break;
                }
              }
              if (foundHole) break;
            }
          }
        }

        if (foundHole && !e.shiftKey) {
          vectorSelection = foundHole;
          vectorRefreshControls();
          return;
        }

        // 3. Trazo más cercano al cursor (hit directo o el vector más próximo)
        const nearestHit = hit || (() => {
          const nr = VectorCAD.findNearestReference(state.dieline, raw);
          if (!nr) return null;
          if (nr.type === 'guide') return { type: 'guide', id: nr.id, guide: nr.guide };
          return { type: 'line', kind: nr.kind || 'cut', index: nr.index };
        })();

        // A. Ctrl + clic: añadir o deseleccionar el trazo más cercano al cursor
        if ((e.ctrlKey || e.metaKey) && nearestHit?.type === 'line') {
          const existing = [];
          if (vectorSelection?.type === 'multi' && Array.isArray(vectorSelection.items)) {
            for (const it of vectorSelection.items) {
              const s = VectorCAD.get(state.dieline, it);
              if (s) existing.push({ s, kind: it.kind || 'cut', index: it.index });
            }
          } else if (vectorSelection?.type === 'line') {
            const prevSeg = VectorCAD.get(state.dieline, vectorSelection);
            if (prevSeg) existing.push({ s: prevSeg, kind: vectorSelection.kind || 'cut', index: vectorSelection.index });
          }
          const alreadyIdx = existing.findIndex(it => it.kind === nearestHit.kind && it.index === nearestHit.index);
          if (alreadyIdx >= 0) {
            existing.splice(alreadyIdx, 1);
            if (existing.length === 0) {
              vectorSelection = null;
              lastSelectedAnchor = null;
            } else if (existing.length === 1) {
              vectorSelection = { type: 'line', kind: existing[0].kind, index: existing[0].index };
              lastSelectedAnchor = vectorSelection;
            } else {
              vectorSelection = buildMultiSelectionFromItems(existing);
            }
            vectorRefreshControls();
            vectorMessage(`Trazo deseleccionado (${existing.length} seleccionados).`);
            return;
          }
          const newSeg = VectorCAD.get(state.dieline, nearestHit);
          if (newSeg) existing.push({ s: newSeg, kind: nearestHit.kind, index: nearestHit.index });
          lastSelectedAnchor = nearestHit;
          vectorSelection = existing.length === 1
            ? { type: 'line', kind: existing[0].kind, index: existing[0].index }
            : buildMultiSelectionFromItems(existing);
          vectorRefreshControls();
          vectorMessage(`${existing.length} trazo(s) seleccionados (Ctrl + clic).`);
          return;
        }

        // B. Shift + clic: seleccionar todos los vectores concatenados desde el primer vector seleccionado hasta el último
        if (e.shiftKey && nearestHit?.type === 'line') {
          const startRef = lastSelectedAnchor?.type === 'line'
            ? lastSelectedAnchor
            : (vectorSelection?.type === 'line'
              ? vectorSelection
              : (vectorSelection?.type === 'multi' && vectorSelection.items?.length
                ? { type: 'line', kind: vectorSelection.items[0].kind || 'cut', index: vectorSelection.items[0].index }
                : null));
          if (startRef) {
            const pathRes = VectorCAD.selectShortestConnectedPath(state.dieline, startRef, nearestHit);
            if (pathRes.items.length > 0) {
              vectorSelection = { type: 'multi', box: pathRes.box, items: pathRes.items };
              lastSelectedAnchor = nearestHit;
              vectorRefreshControls();
              vectorMessage(`${pathRes.items.length} vectores concatenados seleccionados (Shift + clic).`);
              return;
            }
          }
        }

        // C. Clic simple: el 1er clic selecciona, el 2º clic deselecciona
        if (vectorSelection) {
          vectorSelection = null;
          lastSelectedAnchor = null;
          vectorRefreshControls();
          vectorMessage('Selección limpiada.');
          return;
        }

        // Si 'Mismo color de trazo' está activo, seleccionar todos los trazos del mismo color
        if (selectSameColor && nearestHit?.type === 'line') {
          const seg = VectorCAD.get(state.dieline, nearestHit);
          if (seg) {
            const col = getSegmentEffectiveColor(seg, nearestHit.kind);
            const matching = findSegmentsByColor(state.dieline, col);
            if (matching.length > 0) {
              vectorSelection = buildMultiSelectionFromItems(matching);
              lastSelectedAnchor = nearestHit;
              vectorRefreshControls();
              vectorMessage(`${matching.length} trazos con el mismo color seleccionados.`);
              return;
            }
          }
        }

        vectorSelection = foundHole || nearestHit || guideHit;
        lastSelectedAnchor = vectorSelection?.type === 'line' ? vectorSelection : null;
        vectorRefreshControls();
        return;
      }
      if (vectorTool === 'scale') {
        vectorDraft = { scaleOrigin: p };
        const originInp = document.getElementById('vector-scale-origin');
        if (originInp) originInp.value = `${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
        vectorMessage(`Origen de escala fijado en (${p.x.toFixed(2)}, ${p.y.toFixed(2)}).`);
        render2FDieline();
        return;
      }
      if (vectorTool === 'erase' && !hit && guideHit) {
        recordUndoState();
        state.dieline = VectorCAD.deleteGuide(state.dieline, guideHit.id);
        vectorSelection = null;
        markModelModified();
        vectorRefreshControls();
        vectorMessage('Guía eliminada.');
        return;
      }
      if (vectorTool === 'intersect') {
        const targetHit = hit || VectorCAD.hit(state.dieline, raw, Infinity);
        if (!targetHit) { vectorMessage('Haz clic cerca de una línea de corte o de hendido.'); return; }
        if (!vectorDraft?.intersect) {
          vectorDraft = { ref: targetHit, click: raw, intersect: true };
          vectorSelection = targetHit;
          vectorMessage('Primer trazo seleccionado. Haz clic cerca del segundo trazo para prolongarlos hasta encontrarse.');
          vectorRefreshControls();
          return;
        }
        const model = VectorCAD.intersectLines(state.dieline, vectorDraft.ref, targetHit, vectorDraft.click, raw);
        vectorDraft = null;
        vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage('Intersección aplicada: ambos trazos prolongados hasta encontrarse.');
        return;
      }
      if (!hit) { vectorMessage('Pulsa sobre una línea de corte o de hendido.'); return; }
      vectorSelection = hit;
      if (vectorTool === 'erase') { vectorSelection = null; commitVectorEdit(VectorCAD.erase(state.dieline, hit)); }
      else if (vectorTool === 'extend' || vectorTool === 'trim') { vectorSelection = null; commitVectorEdit(VectorCAD.collide(state.dieline, hit, raw, vectorTool === 'extend')); }
      else {
        if (!vectorDraft) { vectorDraft = { ref: hit }; vectorMessage('Primera línea seleccionada. Pulsa la segunda línea de la esquina.'); vectorRefreshControls(); return; }
        const model = VectorCAD.corner(state.dieline, vectorDraft.ref, hit, Number(document.getElementById('vector-value').value), vectorTool === 'fillet');
        vectorDraft = null; vectorSelection = null; commitVectorEdit(model);
      }
    } catch (error) { vectorMessage(error.message || String(error)); }
  }
  function drawVectorDraft(ctx,tf,dpr) {
    if (!vectorEditing) return;

    // A. Render live rectangular marquee crossing selection
    if (boxSelect && Math.hypot(boxSelect.curX - boxSelect.startX, boxSelect.curY - boxSelect.startY) > 2) {
      const minX = Math.min(boxSelect.startX, boxSelect.curX);
      const maxX = Math.max(boxSelect.startX, boxSelect.curX);
      const minY = Math.min(boxSelect.startY, boxSelect.curY);
      const maxY = Math.max(boxSelect.startY, boxSelect.curY);
      const sx1 = tf.toScreenX(minX), sy1 = tf.toScreenY(minY);
      const sx2 = tf.toScreenX(maxX), sy2 = tf.toScreenY(maxY);
      const bx = Math.min(sx1, sx2), by = Math.min(sy1, sy2);
      const bw = Math.abs(sx2 - sx1), bh = Math.abs(sy2 - sy1);

      const isEraseMode = boxSelect.mode === 'erase' || boxSelect.mode === 'erase-partial';
      ctx.save();
      ctx.fillStyle = isEraseMode ? 'rgba(239, 68, 68, 0.16)' : 'rgba(0, 192, 135, 0.14)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = isEraseMode ? '#ef4444' : '#00c087';
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([5 * dpr, 3 * dpr]);
      ctx.strokeRect(bx, by, bw, bh);
      ctx.setLineDash([]);

      if (boxSelect.selectedItems?.length) {
        ctx.strokeStyle = isEraseMode ? '#f97316' : '#00e5ff';
        ctx.lineWidth = 2.5 * dpr;
        ctx.shadowColor = isEraseMode ? 'rgba(239, 68, 68, 0.6)' : 'rgba(0, 229, 255, 0.6)';
        ctx.shadowBlur = 6 * dpr;
        for (const item of boxSelect.selectedItems) {
          const s = item.s;
          ctx.beginPath();
          ctx.moveTo(tf.toScreenX(s.x1), tf.toScreenY(s.y1));
          ctx.lineTo(tf.toScreenX(s.x2), tf.toScreenY(s.y2));
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // B. Highlight multi-segment or single-line selection with dynamic color glow (mismo color del vector, o blanco si hay varios colores)
    if (vectorSelection?.type === 'multi' && vectorSelection?.items?.length) {
      const liveEntries = vectorSelection.items.map(item => {
        const seg = (item.kind === 'fold' ? state.dieline.foldSegments : state.dieline.cutSegments)[item.index];
        return seg ? { s: seg, kind: item.kind || 'cut' } : null;
      }).filter(Boolean);
      if (liveEntries.length) {
        const glowColor = getSelectionGlowColor(liveEntries);
        ctx.save();
        ctx.strokeStyle = glowColor;
        ctx.lineWidth = 3 * dpr;
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = 10 * dpr;
        for (const { s: seg } of liveEntries) {
          ctx.beginPath();
          ctx.moveTo(tf.toScreenX(seg.x1), tf.toScreenY(seg.y1));
          ctx.lineTo(tf.toScreenX(seg.x2), tf.toScreenY(seg.y2));
          ctx.stroke();
        }
        ctx.restore();
      }
    } else if (vectorSelection?.type === 'line') {
      const segs = VectorCAD.getReferenceSegments(state.dieline, vectorSelection);
      if (segs.length) {
        const kind = vectorSelection.kind || 'cut';
        const glowColor = getSelectionGlowColor(segs.map(s => ({ s, kind })));
        ctx.save();
        ctx.strokeStyle = glowColor;
        ctx.lineWidth = 3 * dpr;
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = 10 * dpr;
        for (const seg of segs) {
          ctx.beginPath();
          ctx.moveTo(tf.toScreenX(seg.x1), tf.toScreenY(seg.y1));
          ctx.lineTo(tf.toScreenX(seg.x2), tf.toScreenY(seg.y2));
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 0. Render dragging hole ghost
    if (holeDrag) {
      const dx = holeDrag.curX - holeDrag.startX, dy = holeDrag.curY - holeDrag.startY;
      ctx.save();
      ctx.strokeStyle = '#00c087';
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath();
      for (let i = 0; i < holeDrag.hole.length; i++) {
        const sx = tf.toScreenX(holeDrag.hole[i].x + dx), sy = tf.toScreenY(holeDrag.hole[i].y + dy);
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#00c087';
      ctx.font = 11 * dpr + 'px sans-serif';
      ctx.fillText(`ΔX: ${dx.toFixed(1)} mm, ΔY: ${dy.toFixed(1)} mm`, tf.toScreenX(holeDrag.curX), tf.toScreenY(holeDrag.curY) - 10 * dpr);
      ctx.restore();
    }

    // 1. Highlight selected hole with glowing halo
    if (vectorSelection?.type === 'hole') {
      const face = state.dieline.faces[vectorSelection.face];
      const hole = face?.holes?.[vectorSelection.index];
      if (hole && hole.length) {
        ctx.save();
        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = 3 * dpr;
        ctx.shadowColor = 'rgba(0, 229, 255, 0.6)';
        ctx.shadowBlur = 8 * dpr;
        ctx.beginPath();
        for (let i = 0; i < hole.length; i++) {
          const sx = tf.toScreenX(hole[i].x), sy = tf.toScreenY(hole[i].y);
          if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#00e5ff';
        for (const pt of hole) {
          ctx.beginPath();
          ctx.arc(tf.toScreenX(pt.x), tf.toScreenY(pt.y), 2.5 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // 1b. Render visible Bézier handles and anchors for all bezierPaths (manipulables en Pluma y Seleccionar)
    const drawBezierNodeControls = (path) => {
      if (!path || !Array.isArray(path.nodes) || !path.nodes.length) return;
      ctx.save();
      for (const n of path.nodes) {
        const ax = tf.toScreenX(n.x), ay = tf.toScreenY(n.y);
        ctx.strokeStyle = '#38bdf8';
        ctx.fillStyle = '#38bdf8';
        ctx.lineWidth = 1.2 * dpr;
        if (n.handleIn) {
          const hx = tf.toScreenX(n.handleIn.x), hy = tf.toScreenY(n.handleIn.y);
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(hx, hy); ctx.stroke();
          ctx.beginPath(); ctx.arc(hx, hy, 3.8 * dpr, 0, Math.PI * 2); ctx.fill();
        }
        if (n.handleOut) {
          const hx = tf.toScreenX(n.handleOut.x), hy = tf.toScreenY(n.handleOut.y);
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(hx, hy); ctx.stroke();
          ctx.beginPath(); ctx.arc(hx, hy, 3.8 * dpr, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#0284c7';
        ctx.lineWidth = 1.6 * dpr;
        ctx.fillRect(ax - 3.5 * dpr, ay - 3.5 * dpr, 7 * dpr, 7 * dpr);
        ctx.strokeRect(ax - 3.5 * dpr, ay - 3.5 * dpr, 7 * dpr, 7 * dpr);
      }
      ctx.restore();
    };

    if (Array.isArray(state.dieline?.bezierPaths) && state.dieline.bezierPaths.length > 0) {
      for (const bp of state.dieline.bezierPaths) {
        drawBezierNodeControls(bp);
      }
    }

    // 1c. Active Pen Bézier path draft & live curve preview
    if (vectorDraft?.penPath) {
      const bp = vectorDraft.penPath;
      const strokeColor = bp.kind === 'fold' ? '#e5007d' : '#009ee3';
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.8 * dpr;
      const pts = VectorCAD.sampleBezierPathPoints(bp, 24);
      if (pts.length >= 2) {
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const sx = tf.toScreenX(pt.x), sy = tf.toScreenY(pt.y);
          if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        });
        ctx.stroke();
      }
      // Live preview curve from last node to cursor (when not currently dragging a handle)
      if (!penDrag && vectorPointer && bp.nodes.length >= 1) {
        const last = bp.nodes[bp.nodes.length - 1];
        const c1 = last.handleOut || { x: last.x, y: last.y };
        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.beginPath();
        ctx.moveTo(tf.toScreenX(last.x), tf.toScreenY(last.y));
        ctx.bezierCurveTo(
          tf.toScreenX(c1.x), tf.toScreenY(c1.y),
          tf.toScreenX(vectorPointer.x), tf.toScreenY(vectorPointer.y),
          tf.toScreenX(vectorPointer.x), tf.toScreenY(vectorPointer.y)
        );
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
      drawBezierNodeControls(bp);
    }

    if (!vectorPointer) return;

    // 1d. Fill tool hover preview
    if (vectorTool === 'fill') {
      const region = findClosedRegionAtPoint(state.dieline, vectorPointer);
      if (region && Array.isArray(region.polygon) && region.polygon.length >= 3) {
        ctx.save();
        ctx.beginPath();
        region.polygon.forEach((pt, idx) => {
          const sx = tf.toScreenX(pt.x), sy = tf.toScreenY(pt.y);
          if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        for (const hole of (region.holes || [])) {
          hole.forEach((pt, idx) => {
            const sx = tf.toScreenX(pt.x), sy = tf.toScreenY(pt.y);
            if (idx === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
          });
          ctx.closePath();
        }
        ctx.fillStyle = document.getElementById('vector-fill-color')?.value || '#38bdf8';
        ctx.globalAlpha = 0.28;
        ctx.fill('evenodd');
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    // 1e. Move tool ghost preview (resalta el vector agarrado y muestra fantasma libre u ortogonal)
    if (vectorTool === 'move') {
      const hasGrabbed = Boolean(vectorDraft?.moveRef);
      const ref = hasGrabbed ? vectorDraft.moveRef : VectorCAD.findNearestReference(state.dieline, vectorPointer);
      if (ref) {
        const diag = Math.hypot(ctx.canvas.width, ctx.canvas.height) + 200;
        const segs = ref.type === 'multi' && Array.isArray(ref.items)
          ? ref.items.map(it => VectorCAD.get(state.dieline, it)).filter(Boolean)
          : VectorCAD.getReferenceSegments(state.dieline, ref);
        ctx.save();
        // Resaltar vector original
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 2.2 * dpr;
        ctx.beginPath();
        if (ref.type === 'guide') {
          const sx0 = tf.toScreenX(ref.p0.x), sy0 = tf.toScreenY(ref.p0.y);
          ctx.moveTo(sx0 - ref.v.x * diag, sy0 - ref.v.y * diag);
          ctx.lineTo(sx0 + ref.v.x * diag, sy0 + ref.v.y * diag);
        } else {
          for (const s of segs) {
            ctx.moveTo(tf.toScreenX(s.x1), tf.toScreenY(s.y1));
            ctx.lineTo(tf.toScreenX(s.x2), tf.toScreenY(s.y2));
          }
        }
        ctx.stroke();

        // Si ya está agarrado, dibujar el fantasma desplazado (modo todo, extremo o prolongar)
        if (hasGrabbed) {
          const isEditingDist = document.activeElement?.id === 'vector-move-dist';
          if (!isEditingDist && vectorPointer) {
            vectorDraft.lastCursor = { x: vectorPointer.x, y: vectorPointer.y };
          }
          const typedDist = parseOptionalPositive('vector-move-dist');
          const curPt = isEditingDist ? (vectorDraft.lastCursor || vectorPointer) : vectorPointer;
          const mode = vectorDraft.moveMode || 'whole';

          if ((mode === 'endpoint' || mode === 'slide') && vectorDraft.endKey && vectorDraft.fixedPt && vectorDraft.endPt) {
            const target = computeMoveEndpointTarget(vectorDraft, curPt, typedDist, moveShiftHeld);
            const fx = tf.toScreenX(target.fixedPt.x), fy = tf.toScreenY(target.fixedPt.y);
            const nx = tf.toScreenX(target.newEnd.x), ny = tf.toScreenY(target.newEnd.y);

            // En modo Prolongar (G×3), dibujar una línea guía tenue con el ángulo bloqueado
            if (mode === 'slide') {
              ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
              ctx.lineWidth = 1.2 * dpr;
              ctx.setLineDash([4 * dpr, 4 * dpr]);
              ctx.beginPath();
              ctx.moveTo(fx - target.ux * diag, fy - target.uy * diag);
              ctx.lineTo(fx + target.ux * diag, fy + target.uy * diag);
              ctx.stroke();
            }

            // Trazo fantasma desde el extremo fijo hasta el nuevo extremo
            ctx.strokeStyle = mode === 'slide' ? '#22d3ee' : '#f59e0b';
            ctx.lineWidth = 2.2 * dpr;
            ctx.setLineDash([6 * dpr, 4 * dpr]);
            ctx.beginPath();
            ctx.moveTo(fx, fy);
            ctx.lineTo(nx, ny);
            ctx.stroke();
            ctx.setLineDash([]);

            // Marca del extremo fijo (ancla) y del extremo móvil
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.3 * dpr;
            ctx.beginPath();
            ctx.arc(fx, fy, 4 * dpr, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = mode === 'slide' ? '#22d3ee' : '#f59e0b';
            ctx.beginPath();
            ctx.arc(nx, ny, 4.5 * dpr, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = mode === 'slide' ? '#22d3ee' : '#fbbf24';
            ctx.font = 11.5 * dpr + 'px sans-serif';
            const label = mode === 'slide'
              ? `Prolongar (G×3): ${target.deltaLen >= 0 ? '+' : ''}${target.deltaLen.toFixed(1)} mm (L ${target.newLen.toFixed(1)} mm)`
              : `Extremo (G×2): L ${target.newLen.toFixed(1)} mm · ${target.angleDeg.toFixed(1)}°`;
            ctx.fillText(label, nx + 10 * dpr, ny - 8 * dpr);
          } else {
            const activeDist = typedDist || (moveCopyRepeatDist > 0 ? moveCopyRepeatDist : null);
            const { dx, dy, orthoAxis } = computeMoveDelta(vectorDraft.origin, curPt, activeDist, moveShiftHeld);

            const isCopyMode = moveCopyRepeatDist !== null && moveCopyRepeatDist > 0;
            ctx.strokeStyle = isCopyMode ? '#38bdf8' : '#22c55e';
            ctx.lineWidth = 1.8 * dpr;
            ctx.setLineDash([6 * dpr, 4 * dpr]);
            ctx.beginPath();
            if (ref.type === 'guide') {
              const sx0 = tf.toScreenX(ref.p0.x + dx), sy0 = tf.toScreenY(ref.p0.y + dy);
              ctx.moveTo(sx0 - ref.v.x * diag, sy0 - ref.v.y * diag);
              ctx.lineTo(sx0 + ref.v.x * diag, sy0 + ref.v.y * diag);
            } else {
              for (const s of segs) {
                ctx.moveTo(tf.toScreenX(s.x1 + dx), tf.toScreenY(s.y1 + dy));
                ctx.lineTo(tf.toScreenX(s.x2 + dx), tf.toScreenY(s.y2 + dy));
              }
            }
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = isCopyMode ? '#38bdf8' : '#4ade80';
            ctx.font = 11.5 * dpr + 'px sans-serif';
            const prefix = isCopyMode ? '📋 ' : '';
            const label = orthoAxis
              ? `${prefix}${orthoAxis === 'x' ? '↔' : '↕'} ${Math.hypot(dx, dy).toFixed(1)} mm`
              : `${prefix}ΔX ${dx.toFixed(1)} · ΔY ${(-dy).toFixed(1)} mm`;
            ctx.fillText(label, tf.toScreenX(vectorDraft.origin.x + dx) + 10 * dpr, tf.toScreenY(vectorDraft.origin.y + dy) - 8 * dpr);
          }
        }
        ctx.restore();
      }
      return;
    }

    // 1f. Mirror axis interactive guide preview & Stroke hover highlight
    if (vectorTool === 'mirror') {
      const q = vectorPointer;
      const customAngle = parseOptionalFinite('vector-mirror-angle');
      const diag = Math.hypot(ctx.canvas.width, ctx.canvas.height) + 200;
      ctx.save();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.8 * dpr;
      ctx.setLineDash([8 * dpr, 5 * dpr]);
      ctx.beginPath();
      let label;
      if (customAngle !== null) {
        const rad = customAngle * Math.PI / 180;
        const dx = Math.cos(rad);
        const dy = -Math.sin(rad);
        const sx = tf.toScreenX(q.x), sy = tf.toScreenY(q.y);
        ctx.moveTo(sx - dx * diag, sy - dy * diag);
        ctx.lineTo(sx + dx * diag, sy + dy * diag);
        label = `Eje espejo ${customAngle}°`;
      } else if (mirrorAxisOrientation === 'h') {
        const sy = tf.toScreenY(q.y);
        ctx.moveTo(0, sy);
        ctx.lineTo(ctx.canvas.width, sy);
        label = `Eje espejo Y = ${q.y.toFixed(1)} mm`;
      } else {
        const sx = tf.toScreenX(q.x);
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, ctx.canvas.height);
        label = `Eje espejo X = ${q.x.toFixed(1)} mm`;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#facc15';
      ctx.font = 11.5 * dpr + 'px sans-serif';
      ctx.fillText(label, tf.toScreenX(q.x) + 10 * dpr, tf.toScreenY(q.y) - 8 * dpr);
      ctx.restore();
      return;
    }
    if (vectorTool === 'array') {
      const q = vectorPointer;
      ctx.save();
      if (!vectorDraft?.arrayCenter) {
        const sx = tf.toScreenX(q.x), sy = tf.toScreenY(q.y);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 1.6 * dpr;
        ctx.beginPath();
        ctx.arc(sx, sy, 6 * dpr, 0, Math.PI * 2);
        ctx.moveTo(sx - 10 * dpr, sy); ctx.lineTo(sx + 10 * dpr, sy);
        ctx.moveTo(sx, sy - 10 * dpr); ctx.lineTo(sx, sy + 10 * dpr);
        ctx.stroke();
        ctx.fillStyle = '#facc15';
        ctx.font = 11.5 * dpr + 'px sans-serif';
        ctx.fillText(`Centro de giro (${q.x.toFixed(1)}, ${q.y.toFixed(1)})`, sx + 12 * dpr, sy - 8 * dpr);
        ctx.restore();
        return;
      }
      const center = vectorDraft.arrayCenter;
      const cxScreen = tf.toScreenX(center.x), cyScreen = tf.toScreenY(center.y);
      const qxScreen = tf.toScreenX(q.x), qyScreen = tf.toScreenY(q.y);
      const typedDeg = parseOptionalFinite('vector-array-angle');
      const snapStep = getArrayAngleSnapStep(moveCtrlHeld, moveShiftHeld);
      const angleDeg = typedDeg !== null ? typedDeg : computeArrayLiveAngle(center, vectorDraft.arrayItems, q, snapStep);
      const copies = Math.max(1, Math.min(360, Math.round(Number(document.getElementById('vector-array-count')?.value) || 1)));
      const segs = getArrayPreviewSegments(state.dieline, vectorDraft.arrayItems);

      // Radio guía desde centro de giro hasta el cursor
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.7)';
      ctx.lineWidth = 1.3 * dpr;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.moveTo(cxScreen, cyScreen);
      ctx.lineTo(qxScreen, qyScreen);
      ctx.stroke();

      // Vista previa en tiempo real de todas las copias rotadas
      if (Math.abs(angleDeg) > 1e-4 && segs.length) {
        const maxDrawCopies = Math.min(copies, 120);
        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = 1.6 * dpr;
        ctx.setLineDash([5 * dpr, 3 * dpr]);
        ctx.beginPath();
        for (let k = 1; k <= maxDrawCopies; k++) {
          const rad = -(angleDeg * k) * Math.PI / 180;
          const cos = Math.cos(rad), sin = Math.sin(rad);
          for (const s of segs) {
            const dx1 = s.x1 - center.x, dy1 = s.y1 - center.y;
            const dx2 = s.x2 - center.x, dy2 = s.y2 - center.y;
            const r1x = center.x + dx1 * cos - dy1 * sin;
            const r1y = center.y + dx1 * sin + dy1 * cos;
            const r2x = center.x + dx2 * cos - dy2 * sin;
            const r2y = center.y + dx2 * sin + dy2 * cos;
            ctx.moveTo(tf.toScreenX(r1x), tf.toScreenY(r1y));
            ctx.lineTo(tf.toScreenX(r2x), tf.toScreenY(r2y));
          }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Marca dorada del centro de giro
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.4 * dpr;
      ctx.beginPath();
      ctx.arc(cxScreen, cyScreen, 5 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#facc15';
      ctx.font = 11.5 * dpr + 'px sans-serif';
      const snapBadge = snapStep > 0 ? ` (${snapStep}°)` : '';
      ctx.fillText(`Array ${angleDeg.toFixed(1)}°${snapBadge} × ${copies} copia(s)`, qxScreen + 12 * dpr, qyScreen - 8 * dpr);
      ctx.restore();
      return;
    }
    if (vectorTool === 'stroke') {
      const ref = VectorCAD.findNearestReference(state.dieline, vectorPointer);
      if (ref && ref.type !== 'guide') {
        const segs = VectorCAD.getReferenceSegments(state.dieline, ref);
        ctx.save();
        ctx.strokeStyle = document.getElementById('vector-stroke-color')?.value || '#facc15';
        ctx.lineWidth = 3 * dpr;
        ctx.beginPath();
        for (const s of segs) {
          ctx.moveTo(tf.toScreenX(s.x1), tf.toScreenY(s.y1));
          ctx.lineTo(tf.toScreenX(s.x2), tf.toScreenY(s.y2));
        }
        ctx.stroke();
        ctx.restore();
      }
      return;
    }

    // 2. Magnetic Snap Marker
    if (vectorPointer.snapped) {
      const sx = tf.toScreenX(vectorPointer.x), sy = tf.toScreenY(vectorPointer.y);
      ctx.save();
      ctx.strokeStyle = '#00c087';
      ctx.fillStyle = 'rgba(0, 192, 135, 0.25)';
      ctx.lineWidth = 2 * dpr;
      if (vectorPointer.snapType === 'endpoint') {
        ctx.strokeRect(sx - 5 * dpr, sy - 5 * dpr, 10 * dpr, 10 * dpr);
        ctx.fillRect(sx - 5 * dpr, sy - 5 * dpr, 10 * dpr, 10 * dpr);
      } else if (vectorPointer.snapType === 'midpoint') {
        ctx.beginPath();
        ctx.moveTo(sx, sy - 6 * dpr);
        ctx.lineTo(sx + 6 * dpr, sy + 5 * dpr);
        ctx.lineTo(sx - 6 * dpr, sy + 5 * dpr);
        ctx.closePath();
        ctx.stroke(); ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(sx, sy, 5 * dpr, 0, Math.PI * 2);
        ctx.stroke(); ctx.fill();
      }
      ctx.restore();
    }

    // 2b. Parallel Tool preview (resalta referencia y previsualiza línea, círculo o guía paralela)
    if (vectorTool === 'parallel') {
      const hasCaptured = Boolean(vectorDraft?.parallelRef);
      const ref = hasCaptured ? vectorDraft.parallelRef : VectorCAD.findNearestReference(state.dieline, vectorPointer);
      const targetPt = hasCaptured
        ? (document.activeElement?.id === 'vector-parallel-dist' && vectorDraft.sidePoint ? vectorDraft.sidePoint : vectorPointer)
        : vectorPointer;
      if (ref) {
        const diag = Math.hypot(ctx.canvas.width, ctx.canvas.height) + 200;
        ctx.save();
        // 1. Resaltar la referencia (segmento, círculo o guía)
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
        ctx.lineWidth = 2.2 * dpr;
        ctx.beginPath();
        if (ref.type === 'circle') {
          ctx.arc(tf.toScreenX(ref.cx), tf.toScreenY(ref.cy), ref.radius * tf.scale, 0, Math.PI * 2);
        } else if (ref.type === 'segment' && ref.segment) {
          ctx.moveTo(tf.toScreenX(ref.segment.x1), tf.toScreenY(ref.segment.y1));
          ctx.lineTo(tf.toScreenX(ref.segment.x2), tf.toScreenY(ref.segment.y2));
        } else {
          const sx0 = tf.toScreenX(ref.p0.x), sy0 = tf.toScreenY(ref.p0.y);
          ctx.moveTo(sx0 - ref.v.x * diag, sy0 - ref.v.y * diag);
          ctx.lineTo(sx0 + ref.v.x * diag, sy0 + ref.v.y * diag);
        }
        ctx.stroke();

        // 2. Previsualizar el paralelo (si ya hubo 1er clic o si Repetir distancia está activo)
        if (hasCaptured || (parallelLockedDist !== null && parallelLockedDist > 0)) {
          const typedDist = parseOptionalPositive('vector-parallel-dist');
          const liveDist = VectorCAD.parallelDistanceToPoint(ref, targetPt);
          const previewDist = parallelLockedDist || typedDist || liveDist;
          if (previewDist >= 0.1) {
            try {
              const spec = VectorCAD.parallelEntityPreview(ref, targetPt, previewDist);
              const color = spec.type === 'guide'
                ? 'rgba(148, 197, 255, 0.7)'
                : (spec.kind === 'fold' ? '#e5007d' : '#009ee3');
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.6 * dpr;
              ctx.setLineDash([6 * dpr, 4 * dpr]);
              ctx.beginPath();
              if (spec.type === 'circle') {
                ctx.arc(tf.toScreenX(spec.cx), tf.toScreenY(spec.cy), spec.radius * tf.scale, 0, Math.PI * 2);
              } else if (spec.type === 'segment') {
                ctx.moveTo(tf.toScreenX(spec.p1.x), tf.toScreenY(spec.p1.y));
                ctx.lineTo(tf.toScreenX(spec.p2.x), tf.toScreenY(spec.p2.y));
              } else {
                const px = tf.toScreenX(spec.pOffset.x), py = tf.toScreenY(spec.pOffset.y);
                ctx.moveTo(px - spec.v.x * diag, py - spec.v.y * diag);
                ctx.lineTo(px + spec.v.x * diag, py + spec.v.y * diag);
              }
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.fillStyle = color;
              ctx.font = 11.5 * dpr + 'px sans-serif';
              const tag = parallelLockedDist
                ? `Paralelo ${previewDist.toFixed(1)} mm 🔒`
                : `Paralelo ${previewDist.toFixed(1)} mm`;
              ctx.fillText(tag, tf.toScreenX(targetPt.x) + 10 * dpr, tf.toScreenY(targetPt.y) - 8 * dpr);
            } catch {}
          }
        }
        ctx.restore();
      }
      return;
    }

    // 3. Guide Tool infinite preview (horizontal, vertical o ángulo personalizado)
    if (vectorTool === 'guide') {
      const q = vectorPointer;
      const customAngle = parseOptionalFinite('vector-guide-angle');
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.55)';
      ctx.lineWidth = 1.2 * dpr;
      ctx.setLineDash([8 * dpr, 6 * dpr]);
      ctx.beginPath();
      let label;
      if (customAngle !== null) {
        const rad = customAngle * Math.PI / 180;
        const dx = Math.cos(rad);
        const dy = -Math.sin(rad);
        const diag = Math.hypot(ctx.canvas.width, ctx.canvas.height) + 200;
        const sx = tf.toScreenX(q.x), sy = tf.toScreenY(q.y);
        ctx.moveTo(sx - dx * diag, sy - dy * diag);
        ctx.lineTo(sx + dx * diag, sy + dy * diag);
        label = `Guía ${customAngle}°`;
      } else if (guideOrientation === 'h') {
        const sy = tf.toScreenY(q.y);
        ctx.moveTo(0, sy);
        ctx.lineTo(ctx.canvas.width, sy);
        label = `Guía Y = ${q.y.toFixed(1)} mm`;
      } else {
        const sx = tf.toScreenX(q.x);
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, ctx.canvas.height);
        label = `Guía X = ${q.x.toFixed(1)} mm`;
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#93c5fd';
      ctx.font = 11 * dpr + 'px sans-serif';
      ctx.fillText(label, tf.toScreenX(q.x) + 10 * dpr, tf.toScreenY(q.y) - 8 * dpr);
      ctx.restore();
      return;
    }

    // 3b. Rectangle Tool preview (fixed or manual)
    if (vectorTool === 'rect') {
      const fixedW = parseOptionalPositive('vector-rect-width');
      const fixedH = parseOptionalPositive('vector-rect-height');
      const strokeColor = document.getElementById('vector-kind').value === 'fold' ? '#e5007d' : '#009ee3';
      if (fixedW !== null && fixedH !== null) {
        const q = vectorPointer;
        const x1 = tf.toScreenX(q.x - fixedW / 2), y1 = tf.toScreenY(q.y - fixedH / 2);
        const sw = fixedW * tf.scale, sh = fixedH * tf.scale;
        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.strokeRect(x1, y1, sw, sh);
        ctx.setLineDash([]);
        ctx.fillStyle = strokeColor;
        ctx.font = 11 * dpr + 'px sans-serif';
        ctx.fillText(`${fixedW.toFixed(1)} × ${fixedH.toFixed(1)} mm`, x1, y1 - 6 * dpr);
        ctx.restore();
        return;
      }
      if (vectorDraft?.point) {
        const p = vectorDraft.point, q = vectorPointer;
        const minX = Math.min(p.x, q.x), minY = Math.min(p.y, q.y);
        const w = Math.abs(q.x - p.x), h = Math.abs(q.y - p.y);
        const x1 = tf.toScreenX(minX), y1 = tf.toScreenY(minY);
        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([5 * dpr, 4 * dpr]);
        ctx.strokeRect(x1, y1, w * tf.scale, h * tf.scale);
        ctx.setLineDash([]);
        ctx.fillStyle = strokeColor;
        ctx.font = 11 * dpr + 'px sans-serif';
        ctx.fillText(`${w.toFixed(1)} × ${h.toFixed(1)} mm`, tf.toScreenX(q.x) + 8 * dpr, tf.toScreenY(q.y) - 8 * dpr);
        ctx.restore();
      }
      return;
    }

    // 3c. Handle Tool preview ghost (fixed or manual)
    if (vectorTool === 'handle') {
      const fixedW = parseOptionalPositive('vector-handle-width');
      const fixedH = parseOptionalPositive('vector-handle-height');
      const fixedR = parseOptionalPositive('vector-handle-radius');
      const strokeColor = document.getElementById('vector-kind').value === 'fold' ? '#e5007d' : '#009ee3';
      if (fixedW !== null && fixedH !== null) {
        const q = vectorPointer;
        const r = fixedR !== null ? fixedR : Math.min(8, fixedW * 0.25, fixedH * 0.25);
        const rC = Math.max(0, Math.min(r, fixedW / 2, fixedH / 2));
        const x1 = tf.toScreenX(q.x - fixedW / 2), y1 = tf.toScreenY(q.y - fixedH / 2);
        const sw = fixedW * tf.scale, sh = fixedH * tf.scale, sr = rC * tf.scale;
        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x1, y1, sw, sh, sr);
        else ctx.rect(x1, y1, sw, sh);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = strokeColor;
        ctx.font = 11 * dpr + 'px sans-serif';
        ctx.fillText(`Asa ${fixedW}×${fixedH} mm`, x1, y1 - 6 * dpr);
        ctx.restore();
        return;
      }
      if (vectorDraft?.point) {
        const p = vectorDraft.point, q = vectorPointer;
        const minX = Math.min(p.x, q.x), minY = Math.min(p.y, q.y);
        const w = Math.abs(q.x - p.x), h = Math.abs(q.y - p.y);
        const r = fixedR !== null ? fixedR : Math.min(8, w * 0.25, h * 0.25);
        const rC = Math.max(0, Math.min(r, w / 2, h / 2));
        const x1 = tf.toScreenX(minX), y1 = tf.toScreenY(minY);
        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x1, y1, w * tf.scale, h * tf.scale, rC * tf.scale);
        else ctx.rect(x1, y1, w * tf.scale, h * tf.scale);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = strokeColor;
        ctx.font = 11 * dpr + 'px sans-serif';
        ctx.fillText(`Asa ${w.toFixed(1)}×${h.toFixed(1)} mm`, tf.toScreenX(q.x) + 8 * dpr, tf.toScreenY(q.y) - 8 * dpr);
        ctx.restore();
      }
      return;
    }

    // 4. Circle Tool preview (fixed radius when typed, otherwise falls through to manual draft)
    if (vectorTool === 'circle' && !vectorDraft?.point) {
      const r = parseOptionalPositive('vector-circle-radius');
      if (r !== null) {
        const q = vectorPointer;
        ctx.save();
        ctx.strokeStyle = '#009ee3';
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.beginPath();
        ctx.arc(tf.toScreenX(q.x), tf.toScreenY(q.y), r * tf.scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#009ee3';
        ctx.font = 11 * dpr + 'px sans-serif';
        ctx.fillText(`R ${r} mm`, tf.toScreenX(q.x) + r * tf.scale + 6 * dpr, tf.toScreenY(q.y));
        ctx.restore();
      }
      return;
    }

    // 4b. Intersección (I) live preview after 1st click
    if (vectorTool === 'intersect' && vectorDraft?.intersect && vectorDraft.ref && vectorPointer && state.dieline) {
      const secondHit = VectorCAD.hit(state.dieline, vectorPointer, Infinity);
      if (secondHit && (secondHit.kind !== vectorDraft.ref.kind || secondHit.index !== vectorDraft.ref.index)) {
        const preview = VectorCAD.intersectPreview(state.dieline, vectorDraft.ref, secondHit, vectorDraft.click, vectorPointer);
        if (preview) {
          ctx.save();
          ctx.strokeStyle = '#00e5ff';
          ctx.lineWidth = 2 * dpr;
          ctx.setLineDash([5 * dpr, 4 * dpr]);
          ctx.beginPath();
          ctx.moveTo(tf.toScreenX(preview.movedS.x), tf.toScreenY(preview.movedS.y));
          ctx.lineTo(tf.toScreenX(preview.vertex.x), tf.toScreenY(preview.vertex.y));
          ctx.lineTo(tf.toScreenX(preview.movedT.x), tf.toScreenY(preview.movedT.y));
          ctx.stroke();
          ctx.setLineDash([]);
          const vx = tf.toScreenX(preview.vertex.x), vy = tf.toScreenY(preview.vertex.y);
          ctx.fillStyle = '#00e5ff';
          ctx.beginPath();
          ctx.arc(vx, vy, 4 * dpr, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.2 * dpr;
          ctx.stroke();
          ctx.restore();
        }
      }
      return;
    }

    // Cota (Acotar ortogonal en X / Y) draft preview
    if (vectorTool === 'dimension' && vectorDraft?.point && vectorPointer) {
      const p = vectorDraft.point;
      let q = vectorPointer;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      if (Math.abs(dx) >= Math.abs(dy)) {
        q = { x: q.x, y: p.y };
      } else {
        q = { x: p.x, y: q.y };
      }
      const sx1 = tf.toScreenX(p.x), sy1 = tf.toScreenY(p.y);
      const sx2 = tf.toScreenX(q.x), sy2 = tf.toScreenY(q.y);
      const len = Math.hypot(q.x - p.x, q.y - p.y);

      ctx.save();
      ctx.strokeStyle = '#0284c7';
      ctx.fillStyle = '#0284c7';
      ctx.lineWidth = 1.5 * dpr;

      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.stroke();

      const ang = Math.atan2(sy2 - sy1, sx2 - sx1);
      const headLen = Math.min(6 * dpr, Math.hypot(sx2 - sx1, sy2 - sy1) * 0.25);
      if (Math.hypot(sx2 - sx1, sy2 - sy1) > 10 * dpr) {
        const drawHead = (hx, hy, a) => {
          ctx.beginPath();
          ctx.moveTo(hx, hy);
          ctx.lineTo(hx - headLen * Math.cos(a - Math.PI / 6), hy - headLen * Math.sin(a - Math.PI / 6));
          ctx.lineTo(hx - headLen * Math.cos(a + Math.PI / 6), hy - headLen * Math.sin(a + Math.PI / 6));
          ctx.closePath();
          ctx.fill();
        };
        drawHead(sx1, sy1, ang + Math.PI);
        drawHead(sx2, sy2, ang);
      }

      const mx = (sx1 + sx2) * 0.5, my = (sy1 + sy2) * 0.5;
      const txt = `${len.toFixed(1)} mm`;
      ctx.font = `600 ${Math.round(11 * dpr)}px "Inter", sans-serif`;
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(mx - tw * 0.5 - 4 * dpr, my - 8 * dpr, tw + 8 * dpr, 16 * dpr);
      ctx.strokeStyle = '#0284c7';
      ctx.strokeRect(mx - tw * 0.5 - 4 * dpr, my - 8 * dpr, tw + 8 * dpr, 16 * dpr);
      ctx.fillStyle = '#0284c7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, mx, my);
      ctx.restore();
      return;
    }

    // 5. Scale origin crosshair
    if (vectorTool === 'scale') {
      const b = state.dieline?.bounds || { minX: 0, maxX: 0, minY: 0, maxY: 0 };
      const org = vectorDraft?.scaleOrigin || { x: (b.minX + b.maxX) * 0.5, y: (b.minY + b.maxY) * 0.5 };
      const sx = tf.toScreenX(org.x), sy = tf.toScreenY(org.y);
      ctx.save();
      ctx.strokeStyle = '#e11d48';
      ctx.lineWidth = 1.6 * dpr;
      ctx.beginPath();
      ctx.arc(sx, sy, 6 * dpr, 0, Math.PI * 2);
      ctx.moveTo(sx - 10 * dpr, sy); ctx.lineTo(sx + 10 * dpr, sy);
      ctx.moveTo(sx, sy - 10 * dpr); ctx.lineTo(sx, sy + 10 * dpr);
      ctx.stroke();
      ctx.restore();
      return;
    }

    // 6. Line draft or Circle drag
    if (!vectorDraft?.point) return;
    const p = vectorDraft.point;
    const isTypingLineLen = document.activeElement?.id === 'vector-line-len' || document.activeElement?.id === 'vector-line-angle';
    let q = (vectorTool === 'line' && isTypingLineLen && vectorDraft.aimPoint) ? vectorDraft.aimPoint : vectorPointer;
    if (vectorTool === 'line') {
      const fixedLen = parseOptionalPositive('vector-line-len') || 0;
      const fixedAngle = parseOptionalFinite('vector-line-angle');
      q = computeLineEndPoint(p, q, fixedLen, fixedAngle);
    }
    ctx.save();
    ctx.strokeStyle = document.getElementById('vector-kind').value === 'fold' ? '#e5007d' : '#009ee3';
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([5 * dpr, 4 * dpr]);
    ctx.beginPath();
    if (vectorTool === 'circle') ctx.arc(tf.toScreenX(p.x), tf.toScreenY(p.y), Math.hypot(q.x - p.x, q.y - p.y) * tf.scale, 0, 2 * Math.PI);
    else { ctx.moveTo(tf.toScreenX(p.x), tf.toScreenY(p.y)); ctx.lineTo(tf.toScreenX(q.x), tf.toScreenY(q.y)); }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.font = 12 * dpr + 'px sans-serif';
    const distMm = Math.hypot(q.x - p.x, q.y - p.y);
    const degLive = ((Math.atan2(-(q.y - p.y), q.x - p.x) * 180 / Math.PI) + 360) % 360;
    const draftLabel = vectorTool === 'circle'
      ? `R ${distMm.toFixed(2)} mm`
      : `${distMm.toFixed(2)} mm · ${degLive.toFixed(1)}°`;
    ctx.fillText(draftLabel, tf.toScreenX(q.x) + 8 * dpr, tf.toScreenY(q.y) - 8 * dpr);
    ctx.restore();
  }
  function displayVectorModel(model) {
    state.dieline=model;state.baseDieline=vectorClone(model);state.parametricDieline=model;state.activePart='standard';state.partParams={};state.appliedParts=[];state.draftPart=null;state.partTargetFaceId=null;
    state.selectedFaceId=model.rootFaceId;state.hoveredFaceId=null;
    state.hingeAngles=Object.fromEntries(model.hinges.map(h=>[h.id,0]));
    if(state.artwork){
      if(state.artwork.scope==='face'&&!model.faces.some(f=>f.id===state.artwork.faceId))state.artwork.scope='all';
      refreshArtworkAtlas(model);
    }
    rebuild3DMesh();setMasterFold(state.masterFold);buildHingeSlidersUI(model);vectorRefreshControls();
    if (model.faces?.length) {
      updateDielineInfoUI(model);
      syncParametricInputsUI(model);
    }
    if (typeof updateB1RetranqueosUI === 'function') updateB1RetranqueosUI(model);
  }
  function commitVectorEdit(model) {
    // Si hay un color activo distinto de los estándar (azul corte / magenta hendido), aplicarlo a los trazos recién creados
    const normActive = String(activeStrokeColor || '#009ee3').toLowerCase();
    if (normActive !== '#009ee3' && normActive !== '#e5007d') {
      const prevCutLen = state.dieline?.cutSegments?.length || 0;
      const prevFoldLen = state.dieline?.foldSegments?.length || 0;
      for (let i = prevCutLen; i < (model.cutSegments?.length || 0); i++) {
        if (!model.cutSegments[i].strokeColor) model.cutSegments[i].strokeColor = normActive;
      }
      for (let i = prevFoldLen; i < (model.foldSegments?.length || 0); i++) {
        if (!model.foldSegments[i].strokeColor) model.foldSegments[i].strokeColor = normActive;
      }
    }
    const preservedFoldOrder = state.dieline?.foldOrder ? JSON.parse(JSON.stringify(state.dieline.foldOrder)) : null;
    const preservedViewportBounds = state.dieline?.viewportBounds ? JSON.parse(JSON.stringify(state.dieline.viewportBounds)) : null;
    const wasNewBlankFile = Boolean(state.dieline?.isNewBlankFile);
    if (wasNewBlankFile) model.isNewBlankFile = true;
    if (preservedViewportBounds) model.viewportBounds = preservedViewportBounds;
    model=VectorCAD.rebuild(model,DielineEngine);
    if (preservedFoldOrder) model.foldOrder = preservedFoldOrder;
    if (wasNewBlankFile) model.isNewBlankFile = true;
    if (preservedViewportBounds) model.viewportBounds = preservedViewportBounds;
    recordUndoState();
    displayVectorModel(model);
    markModelModified();
    vectorMessage(model.vectorWarning||'Cambio aplicado. Exporta o guarda en la biblioteca.');
  }
  function updateB1RetranqueosUI(model = state.dieline) {
    const container = document.getElementById('b1-retranqueos-control');
    const btn = document.getElementById('btn-b1-retranqueos');
    const menu = document.getElementById('b1-retranqueos-menu');
    const badge = document.getElementById('b1-retranqueo-badge');
    const resetBtn = document.getElementById('btn-b1-retranqueo-reset');
    if (!container) return;
    const toggleClass = (el, cls, force) => {
      if (!el || !el.classList) return;
      if (typeof el.classList.toggle === 'function') el.classList.toggle(cls, force);
      else if (force) el.classList.add?.(cls);
      else el.classList.remove?.(cls);
    };
    const isB1 = Boolean(model && typeof DielineEngine?.detectB1AmericanBox === 'function' && DielineEngine.detectB1AmericanBox(model).isB1);
    toggleClass(container, 'hidden', !isB1);
    if (!isB1) {
      menu?.classList?.add?.('hidden');
      if (typeof btn?.setAttribute === 'function') btn.setAttribute('aria-expanded', 'false');
      return;
    }
    const activeVal = Number(model.b1RetranqueoMm) || 0;
    const hasActive = activeVal > 0;
    toggleClass(btn, 'active', hasActive);
    if (badge) {
      badge.textContent = hasActive ? `${String(activeVal).replace('.', ',')} mm` : '';
      toggleClass(badge, 'hidden', !hasActive);
    }
    toggleClass(resetBtn, 'hidden', !hasActive);
    if (typeof container.querySelectorAll === 'function') {
      container.querySelectorAll('.btn-b1-retranqueo-opt').forEach(opt => {
        const v = Number(opt.dataset?.retranqueo);
        toggleClass(opt, 'active', hasActive && Math.abs(v - activeVal) < 1e-6);
      });
    }
  }

  function applyB1RetranqueoOption(retranqueoMm) {
    if (!state.dieline || typeof DielineEngine?.applyB1Retranqueo !== 'function') return;
    const targetVal = Number(retranqueoMm);
    if (!Number.isFinite(targetVal) || targetVal < 0) return;
    const currentVal = Number(state.dieline.b1RetranqueoMm) || 0;
    if (Math.abs(targetVal - currentVal) < 1e-6) return;
    const info = DielineEngine.detectB1AmericanBox(state.dieline);
    if (!info || !info.isB1) return;

    recordUndoState();
    const angles = { ...state.hingeAngles };
    vectorDraft = null;
    vectorSelection = null;
    artworkDrag = null;

    const nextModel = DielineEngine.applyB1Retranqueo(state.dieline, targetVal);
    displayVectorModel(nextModel);
    state.hingeAngles = angles;
    setMasterFold(state.masterFold);
    updateDielineInfoUI(state.dieline);
    updateB1RetranqueosUI(state.dieline);
    render2FDieline();
    if (typeof vectorMessage === 'function') {
      vectorMessage(targetVal > 0
        ? `Retranqueo para troquel aplicado: ${String(targetVal).replace('.', ',')} mm.`
        : 'Retranqueo para troquel restaurado a 0 mm.');
    }
  }

  function rotateWholeDieline90() {
    if (!state.dieline) return;
    recordUndoState();
    const b = state.dieline.bounds;
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    for (const artwork of getArtworkList()) {
      const x = artwork.centerX, y = artwork.centerY;
      artwork.centerX = cx - (y - cy);
      artwork.centerY = cy + (x - cx);
      artwork.rotation = (((artwork.rotation || 0) + 270) % 360) - 180;
    }
    const angles = {...state.hingeAngles};
    vectorDraft = null; vectorSelection = null; artworkDrag = null;
    displayVectorModel(DielineEngine.rotateDieline90(state.dieline));
    state.hingeAngles = angles;
    state.openParamsValues = {};
    setMasterFold(state.masterFold);
    reset2DView();
    render2FDieline();
    syncArtworkControls();
  }

  function initNumericInputWheelControls() {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    document.addEventListener('wheel', (e) => {
      const target = e.target;
      const el = (target && typeof target.closest === 'function')
        ? target.closest('input')
        : (target && target.tagName === 'INPUT' ? target : null);
      if (!el || el.disabled || el.readOnly) return;

      const type = String(el.type || '').toLowerCase();
      const inputMode = String(el.getAttribute ? (el.getAttribute('inputmode') || '') : '').toLowerCase();
      const isNumeric = type === 'number' || inputMode === 'decimal' || inputMode === 'numeric';
      if (!isNumeric) return;

      const deltaY = Number(e.deltaY);
      if (!Number.isFinite(deltaY) || deltaY === 0) return;

      e.preventDefault();
      e.stopPropagation();

      const dir = deltaY < 0 ? 1 : -1;
      const stepAttr = el.getAttribute ? el.getAttribute('step') : null;
      let step = 1;
      if (stepAttr && stepAttr !== 'any' && Number.isFinite(Number(stepAttr)) && Number(stepAttr) > 0) {
        step = Number(stepAttr);
      } else if (el.id === 'vector-scale-factor' || el.id === 'cad-unit-scale') {
        step = 0.1;
      }
      if (e.shiftKey) step = Number((step * 10).toFixed(4));
      else if (e.altKey) step = Math.max(0.05, Number((step * 0.1).toFixed(4)));

      const raw = String(el.value ?? '').trim().replace(',', '.');
      const hasVal = raw !== '' && Number.isFinite(Number(raw));
      const cur = hasVal ? Number(raw) : 0;

      const minAttr = el.getAttribute ? el.getAttribute('min') : null;
      const maxAttr = el.getAttribute ? el.getAttribute('max') : null;
      let min = (minAttr !== null && minAttr !== '' && Number.isFinite(Number(minAttr))) ? Number(minAttr) : null;
      const max = (maxAttr !== null && maxAttr !== '' && Number.isFinite(Number(maxAttr))) ? Number(maxAttr) : null;

      if (min === null) {
        const allowNegative = /(angle|dx|dy|hinge|art-x|art-y)/i.test(el.id || '');
        if (!allowNegative) {
          min = (el.id === 'vector-scale-factor' || el.id === 'cad-unit-scale') ? 0.1 : 0;
        }
      }

      let next;
      if (!hasVal && min !== null && min > 0 && dir > 0) {
        next = min;
      } else {
        next = cur + dir * step;
      }
      if (min !== null && next < min) next = min;
      if (max !== null && next > max) next = max;
      next = Number(next.toFixed(4));

      el.value = String(next);
      if (typeof Event === 'function' && typeof el.dispatchEvent === 'function') {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        if (typeof el.oninput === 'function') el.oninput({ target: el });
        if (typeof el.onchange === 'function') el.onchange({ target: el });
      }
      if (el.closest?.('#vector-tool-modal, #vector-controls')) {
        render2FDieline();
      }
    }, { passive: false });
  }

  function initVectorEditor() {
    const controls=document.getElementById('vector-controls');
    const upImg = document.getElementById('vector-upload-image');
    if (upImg) upImg.onclick = () => document.getElementById('artwork-file-input')?.click();
    const mvImg = document.getElementById('vector-move-image');
    if (mvImg) mvImg.onclick = () => {
      if (!state.artwork) { vectorMessage('Sube primero una imagen.'); return; }
      vectorDraft = null; vectorSelection = null; state.toolMode = 'select'; state.artworkEditing = true;
      syncArtworkControls(); render2FDieline(); vectorMessage('Arrastra la imagen en el plano.');
    };
    const adjImg = document.getElementById('vector-adjust-image');
    if (adjImg) adjImg.onclick = () => { if (state.artwork) openArtworkOptions(); else vectorMessage('Sube primero una imagen.'); };
    if (controls) controls.hidden = false;
    const toggle = on => {
      vectorEditing = on;
      if (controls) controls.hidden = false;
      const toggleBtn = document.getElementById('vector-toggle');
      if (toggleBtn?.setAttribute) toggleBtn.setAttribute('aria-expanded', String(on));
      vectorSelection = null;
      vectorDraft = null;
      const m = document.getElementById('vector-tool-modal');
      if (m) m.hidden = true;
      if (on) {
        setVectorTool('select');
      } else {
        state.pickingDimensionArea = null;
        ['l', 'w', 'h'].forEach(k => {
          document.getElementById('btn-pick-dim-' + k)?.classList.remove('active-target');
        });
        render2FDieline();
      }
    };
    const toggleBtnEl = document.getElementById('vector-toggle');
    if (toggleBtnEl) toggleBtnEl.onclick = () => toggle(!vectorEditing);
    const closeBtnEl = document.getElementById('vector-close');
    if (closeBtnEl) closeBtnEl.onclick = () => toggle(false);
    for(const tool of ['select','move','dimension','line','pen','rect','circle','handle','fill','stroke','guide','parallel','mirror','array','group','smart-trim','intersect','extend','trim','chamfer','fillet','scale','erase','erase-partial']) {
      const btn = document.getElementById('vector-tool-'+tool);
      if (btn) btn.onclick = () => {
        if (!vectorEditing) toggle(true);
        setVectorTool(tool);
      };
    }

    // Paleta rápida de 6 colores (a la derecha de Corte/Hendido) y colores en opciones de Seleccionar
    const applyColorToCurrentSelection = (hex) => {
      if (!state.dieline) return false;
      const items = getSelectedItemsForGroup();
      if (!items.length) return false;
      const next = VectorCAD.setSegmentsColor(state.dieline, items, hex);
      commitVectorEdit(next);
      vectorMessage(`Color aplicado (${hex}) a ${items.length} trazo(s).`);
      return true;
    };
    const setActiveStrokeColor = (hex, alsoApplySelection = false) => {
      const norm = String(hex || '#009ee3').toLowerCase();
      activeStrokeColor = norm;
      const kindSel = document.getElementById('vector-kind');
      if (kindSel) kindSel.value = norm === '#e5007d' ? 'fold' : 'cut';
      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.canvas-color-dot').forEach(dot => {
          dot.classList.toggle('active', String(dot.dataset?.paletteColor || '').toLowerCase() === norm);
        });
      }
      if (alsoApplySelection) applyColorToCurrentSelection(norm);
      render2FDieline();
    };
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.canvas-color-dot').forEach(dot => {
        dot.onclick = () => setActiveStrokeColor(dot.dataset.paletteColor, true);
      });
      document.querySelectorAll('.vector-select-color-swatch').forEach(sw => {
        sw.onclick = () => {
          const col = sw.dataset.selectColor;
          const picker = document.getElementById('vector-select-color-picker');
          if (picker && col) picker.value = col;
          setActiveStrokeColor(col, true);
        };
      });
    }
    const btnMirrorV = document.getElementById('vector-btn-mirror-v');
    const btnMirrorH = document.getElementById('vector-btn-mirror-h');
    const mirrorAngleInp = document.getElementById('vector-mirror-angle');
    const setMirrorAxisOrient = (orient) => {
      mirrorAxisOrientation = orient === 'h' ? 'h' : 'v';
      if (mirrorAngleInp) mirrorAngleInp.value = '';
      btnMirrorV?.classList?.toggle('active', mirrorAxisOrientation === 'v');
      btnMirrorH?.classList?.toggle('active', mirrorAxisOrientation === 'h');
      render2FDieline();
    };
    if (btnMirrorV) btnMirrorV.onclick = () => setMirrorAxisOrient('v');
    if (btnMirrorH) btnMirrorH.onclick = () => setMirrorAxisOrient('h');
    if (mirrorAngleInp) {
      mirrorAngleInp.oninput = () => {
        const hasAngle = parseOptionalFinite('vector-mirror-angle') !== null;
        btnMirrorV?.classList?.toggle('active', !hasAngle && mirrorAxisOrientation === 'v');
        btnMirrorH?.classList?.toggle('active', !hasAngle && mirrorAxisOrientation === 'h');
        render2FDieline();
      };
      mirrorAngleInp.onkeydown = (e) => {
        if (e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          mirrorAngleInp.blur();
          setMirrorAxisOrient(mirrorAxisOrientation === 'h' ? 'v' : 'h');
          vectorMessage(`Eje de espejo cambiado a ${mirrorAxisOrientation === 'h' ? 'Horizontal' : 'Vertical'}.`);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          mirrorAngleInp.blur();
          render2FDieline();
        }
      };
    }

    const arrayAngleInp = document.getElementById('vector-array-angle');
    const arrayCountInp = document.getElementById('vector-array-count');
    const btnApplyArray = document.getElementById('vector-btn-apply-array');
    if (arrayAngleInp) {
      arrayAngleInp.oninput = () => render2FDieline();
      arrayAngleInp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyActiveArray();
        }
      };
    }
    if (arrayCountInp) {
      arrayCountInp.oninput = () => render2FDieline();
      arrayCountInp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyActiveArray();
        }
      };
    }
    if (btnApplyArray) btnApplyArray.onclick = () => applyActiveArray();

    const toggleSelectSameColor = (forceState = null) => {
      selectSameColor = forceState === null ? !selectSameColor : Boolean(forceState);
      const chk = document.getElementById('vector-select-same-color');
      if (chk) chk.checked = selectSameColor;
      if (selectSameColor && state.dieline && vectorSelection?.type === 'line') {
        const seg = VectorCAD.get(state.dieline, vectorSelection);
        if (seg) {
          const matching = findSegmentsByColor(state.dieline, getSegmentEffectiveColor(seg, vectorSelection.kind));
          if (matching.length > 0) {
            vectorSelection = buildMultiSelectionFromItems(matching);
          }
        }
      }
      vectorRefreshControls();
      vectorMessage(selectSameColor
        ? 'Mismo color de trazo activado: selecciona trazos del mismo color.'
        : 'Mismo color de trazo desactivado.');
    };
    const sameColorChkEl = document.getElementById('vector-select-same-color');
    if (sameColorChkEl) {
      sameColorChkEl.onchange = () => toggleSelectSameColor(sameColorChkEl.checked);
    }

    const selectColorPicker = document.getElementById('vector-select-color-picker');
    if (selectColorPicker) {
      selectColorPicker.oninput = () => setActiveStrokeColor(selectColorPicker.value, true);
    }

    // Herramienta Trazo (color personalizado de trazos)
    const strokeColorInp = document.getElementById('vector-stroke-color');
    const syncStrokeSwatchActive = (hex) => {
      if (typeof document.querySelectorAll !== 'function') return;
      document.querySelectorAll('.vector-stroke-swatch').forEach(sw => {
        sw.classList.toggle('active', String(sw.dataset.strokeColor || '').toLowerCase() === String(hex || '').toLowerCase());
      });
    };
    if (strokeColorInp) {
      strokeColorInp.oninput = () => {
        syncStrokeSwatchActive(strokeColorInp.value);
        render2FDieline();
      };
    }
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.vector-stroke-swatch').forEach(sw => {
        sw.onclick = () => {
          const col = sw.dataset.strokeColor;
          if (strokeColorInp && col) strokeColorInp.value = col;
          syncStrokeSwatchActive(col);
          render2FDieline();
        };
      });
    }
    const btnStrokeReset = document.getElementById('vector-btn-stroke-reset');
    if (btnStrokeReset) {
      btnStrokeReset.onclick = () => {
        if (!state.dieline) return;
        const next = VectorCAD.clearStrokeColors(state.dieline);
        commitVectorEdit(next);
        vectorMessage('Colores de trazo restaurados al original.');
      };
    }

    // Herramienta Grupo (Ctrl+G agrupar, Ctrl+Shift+G desagrupar)
    const getSelectedItemsForGroup = () => {
      if (vectorSelection?.type === 'multi' && vectorSelection.items?.length) return vectorSelection.items;
      if (vectorSelection?.type === 'line') return [{ kind: vectorSelection.kind || 'cut', index: vectorSelection.index }];
      return [];
    };
    const applyGroupSelection = () => {
      if (!state.dieline) return;
      const items = getSelectedItemsForGroup();
      try {
        const res = VectorCAD.groupSegments(state.dieline, items);
        commitVectorEdit(res.model);
        vectorMessage(`${items.length} trazos agrupados (Ctrl+G).`);
      } catch (err) {
        vectorMessage(err.message || String(err));
      }
    };
    const applyUngroupSelection = () => {
      if (!state.dieline) return;
      const items = getSelectedItemsForGroup();
      try {
        const res = VectorCAD.ungroupSegments(state.dieline, items);
        commitVectorEdit(res.model);
        vectorMessage('Grupo desagrupado (Ctrl+Shift+G).');
      } catch (err) {
        vectorMessage(err.message || String(err));
      }
    };
    const btnGroup = document.getElementById('vector-btn-group');
    if (btnGroup) btnGroup.onclick = applyGroupSelection;
    const btnUngroup = document.getElementById('vector-btn-ungroup');
    if (btnUngroup) btnUngroup.onclick = applyUngroupSelection;

    const toggleMoveCopyRepeat = (forceState = null) => {
      const distInp = document.getElementById('vector-move-dist');
      const isCurrentlyOn = moveCopyRepeatDist !== null && moveCopyRepeatDist > 0;
      const nextOn = forceState === null ? !isCurrentlyOn : Boolean(forceState);
      if (!nextOn) {
        moveCopyRepeatDist = null;
        updateMoveLockedUI();
        render2FDieline();
        vectorMessage('Copiar y repetir distancia desactivado en Mover.');
        return;
      }
      const typed = parseOptionalPositive('vector-move-dist');
      let liveDist = 0;
      if (vectorDraft?.moveRef) {
        const cur = vectorDraft.lastCursor || vectorPointer || lastCanvas2DMouse;
        const { dx, dy } = computeMoveDelta(vectorDraft.origin, cur, typed, moveShiftHeld);
        liveDist = Math.hypot(dx, dy);
      }
      const dist = typed || (liveDist >= 0.1 ? +liveDist.toFixed(2) : null) || lastMoveDist;
      if (!dist || !(dist > 0)) {
        updateMoveLockedUI();
        vectorMessage('Mueve el ratón o escribe una distancia para copiar y repetir (Ctrl+Shift+S).');
        return;
      }
      lastMoveDist = +dist.toFixed(2);
      moveCopyRepeatDist = lastMoveDist;
      if (distInp) distInp.value = String(moveCopyRepeatDist);
      updateMoveLockedUI();
      if (vectorDraft?.moveRef) {
        applyActiveMove(null, true, moveShiftHeld);
      } else {
        if (document.activeElement === distInp && typeof distInp.blur === 'function') distInp.blur();
        render2FDieline();
        vectorMessage(`Copiar y repetir activado (${moveCopyRepeatDist} mm). Pulsa G o haz clic en un vector para copiar.`);
      }
    };

    const moveCopyChk = document.getElementById('vector-move-copy-repeat');
    if (moveCopyChk) {
      moveCopyChk.onchange = () => toggleMoveCopyRepeat(moveCopyChk.checked);
    }

    const moveDistInp = document.getElementById('vector-move-dist');
    if (moveDistInp) {
      moveDistInp.oninput = () => {
        if (moveCopyRepeatDist !== null) {
          const v = parseOptionalPositive('vector-move-dist');
          if (v) { moveCopyRepeatDist = v; lastMoveDist = v; updateMoveLockedUI(); }
        }
        render2FDieline();
      };
      moveDistInp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyActiveMove();
        }
      };
    }
    const btnApplyMove = document.getElementById('vector-btn-apply-move');
    if (btnApplyMove) btnApplyMove.onclick = () => applyActiveMove();

    const finishActivePenPath = (closeShape = false) => {
      if (vectorDraft?.penPath) {
        const path = vectorDraft.penPath;
        if (closeShape && path.nodes.length >= 3) path.closed = true;
        vectorDraft = null;
        penDrag = null;
        if (path.nodes.length >= 2) {
          commitPenPath(path);
          vectorMessage(path.closed
            ? 'Figura Bézier cerrada. Arrastra sus manejadores para ajustarla.'
            : 'Trazo Bézier terminado. Arrastra sus manejadores para ajustarlo.');
        } else {
          render2FDieline();
        }
      }
    };
    const btnPenFinish = document.getElementById('vector-btn-pen-finish');
    if (btnPenFinish) btnPenFinish.onclick = () => finishActivePenPath(false);
    const btnPenClose = document.getElementById('vector-btn-pen-close');
    if (btnPenClose) btnPenClose.onclick = () => finishActivePenPath(true);

    // Herramienta Fill: selector de color, muestras rápidas y borrar rellenos
    const fillColorInp = document.getElementById('vector-fill-color');
    const syncFillSwatchActive = (hex) => {
      if (typeof document.querySelectorAll !== 'function') return;
      document.querySelectorAll('.vector-fill-swatch').forEach(sw => {
        sw.classList.toggle('active', String(sw.dataset.fillColor || '').toLowerCase() === String(hex || '').toLowerCase());
      });
    };
    if (fillColorInp) {
      fillColorInp.oninput = () => {
        syncFillSwatchActive(fillColorInp.value);
        render2FDieline();
      };
    }
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.vector-fill-swatch').forEach(sw => {
        sw.onclick = () => {
          const col = sw.dataset.fillColor;
          if (fillColorInp && col) fillColorInp.value = col;
          syncFillSwatchActive(col);
          render2FDieline();
        };
      });
    }
    const btnFillClear = document.getElementById('vector-btn-fill-clear');
    if (btnFillClear) {
      btnFillClear.onclick = () => {
        if (!state.dieline?.regionFills?.length) {
          vectorMessage('No hay rellenos que borrar.');
          return;
        }
        recordUndoState();
        state.dieline.regionFills = [];
        markModelModified();
        render2FDieline();
        vectorMessage('Todos los rellenos eliminados.');
      };
    }

    const releaseActiveToolWithEsc = () => {
      if (vectorDraft?.penPath && vectorDraft.penPath.nodes.length >= 2) {
        commitPenPath(vectorDraft.penPath);
      }
      vectorDraft = null;
      penDrag = null;
      vectorSelection = null;
      lastSelectedAnchor = null;
      boxSelect = null;
      boxSelectCandidate = null;
      resetVectorToolInputs();
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      setVectorTool('select');
      vectorMessage('Herramienta soltada y opciones restablecidas. Seleccionar activo.');
    };

    const btnModalEsc = document.getElementById('vector-modal-esc');
    if (btnModalEsc) btnModalEsc.onclick = releaseActiveToolWithEsc;

    // Sincronizar medida de Chaflán/Radio entre la barra inferior y el campo interno
    const cornerValInp = document.getElementById('vector-corner-value');
    const mainValInp = document.getElementById('vector-value');
    if (cornerValInp && mainValInp) {
      cornerValInp.oninput = () => { mainValInp.value = cornerValInp.value; };
      mainValInp.oninput = () => { cornerValInp.value = mainValInp.value; };
    }

    // Herramienta Paralelo: aplicar distancia y alternar Repetir distancia (Ctrl+Shift+S o checkbox)
    const applyParallelFromInput = () => {
      if (!state.dieline) return;
      const distInp = document.getElementById('vector-parallel-dist');
      const typed = parseOptionalPositive('vector-parallel-dist');
      const dist = typed || parallelLockedDist || lastParallelDist;
      if (!dist || !(dist > 0)) {
        vectorMessage('Introduce una distancia positiva en milímetros.');
        return;
      }
      lastParallelDist = +dist.toFixed(2);
      if (parallelLockedDist !== null) {
        parallelLockedDist = lastParallelDist;
        updateParallelLockedUI();
      }
      if (vectorDraft?.parallelRef) {
        const targetPt = vectorDraft.sidePoint || vectorPointer || lastCanvas2DMouse;
        try {
          const res = VectorCAD.addParallelEntity(state.dieline, vectorDraft.parallelRef, targetPt, dist);
          vectorDraft = null;
          vectorSelection = null;
          if (distInp && parallelLockedDist === null) distInp.value = '';
          if (document.activeElement === distInp && typeof distInp.blur === 'function') distInp.blur();
          if (res.entityType === 'guide') {
            recordUndoState();
            state.dieline = res.model;
            markModelModified();
            vectorRefreshControls();
          } else {
            commitVectorEdit(res.model);
          }
          const typeLabel = res.entityType === 'circle' ? 'Círculo' : (res.entityType === 'segment' ? 'Línea' : 'Guía');
          vectorMessage(`${typeLabel} paralelo creado a ${lastParallelDist} mm. Ctrl+Shift+S para activar/desactivar Repetir distancia.`);
        } catch (err) {
          vectorMessage(err.message || String(err));
        }
      } else {
        vectorMessage('Haz 1er clic sobre un vector (línea, círculo o guía) para hacer el paralelo.');
      }
    };

    const toggleParallelRepeat = (forceState = null) => {
      const distInp = document.getElementById('vector-parallel-dist');
      const isCurrentlyOn = parallelLockedDist !== null && parallelLockedDist > 0;
      const nextOn = forceState === null ? !isCurrentlyOn : Boolean(forceState);
      if (!nextOn) {
        parallelLockedDist = null;
        updateParallelLockedUI();
        render2FDieline();
        vectorMessage('Repetir distancia desactivado.');
        return;
      }
      const typed = parseOptionalPositive('vector-parallel-dist');
      const liveDist = vectorDraft?.parallelRef
        ? VectorCAD.parallelDistanceToPoint(vectorDraft.parallelRef, vectorDraft.sidePoint || vectorPointer || lastCanvas2DMouse)
        : 0;
      const dist = typed || lastParallelDist || (liveDist >= 0.1 ? +liveDist.toFixed(2) : null);
      if (!dist || !(dist > 0)) {
        updateParallelLockedUI();
        vectorMessage('Haz un paralelo o escribe una distancia primero para activar Repetir distancia.');
        return;
      }
      lastParallelDist = +dist.toFixed(2);
      parallelLockedDist = lastParallelDist;
      if (distInp) distInp.value = String(parallelLockedDist);
      updateParallelLockedUI();
      if (vectorDraft?.parallelRef) {
        applyParallelFromInput();
      } else {
        if (document.activeElement === distInp && typeof distInp.blur === 'function') distInp.blur();
        render2FDieline();
        vectorMessage(`Repetir distancia activado (${parallelLockedDist} mm). Haz clic junto a cualquier vector para repetir.`);
      }
    };

    const parallelRepeatChk = document.getElementById('vector-parallel-repeat');
    if (parallelRepeatChk) {
      parallelRepeatChk.onchange = () => toggleParallelRepeat(parallelRepeatChk.checked);
    }

    const parallelDistInp = document.getElementById('vector-parallel-dist');
    if (parallelDistInp) {
      parallelDistInp.oninput = () => {
        if (parallelLockedDist !== null) {
          const v = parseOptionalPositive('vector-parallel-dist');
          if (v) { parallelLockedDist = v; lastParallelDist = v; updateParallelLockedUI(); }
        }
        render2FDieline();
      };
      parallelDistInp.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyParallelFromInput();
        }
      };
    }
    const btnApplyParallel = document.getElementById('vector-btn-apply-parallel');
    if (btnApplyParallel) btnApplyParallel.onclick = () => applyParallelFromInput();

    // Herramienta Guía infinita (Horizontal / Vertical / Ángulo + borrar guías)
    const setGuideOrientation = (orient) => {
      guideOrientation = orient === 'v' ? 'v' : 'h';
      const angInp = document.getElementById('vector-guide-angle');
      if (angInp) angInp.value = '';
      document.getElementById('vector-btn-guide-h')?.classList.toggle('active', guideOrientation === 'h');
      document.getElementById('vector-btn-guide-v')?.classList.toggle('active', guideOrientation === 'v');
      render2FDieline();
    };
    const btnGuideH = document.getElementById('vector-btn-guide-h');
    if (btnGuideH) btnGuideH.onclick = () => setGuideOrientation('h');
    const btnGuideV = document.getElementById('vector-btn-guide-v');
    if (btnGuideV) btnGuideV.onclick = () => setGuideOrientation('v');
    const guideAngleInp = document.getElementById('vector-guide-angle');
    if (guideAngleInp) guideAngleInp.oninput = () => {
      const hasAngle = parseOptionalFinite('vector-guide-angle') !== null;
      document.getElementById('vector-btn-guide-h')?.classList.toggle('active', !hasAngle && guideOrientation === 'h');
      document.getElementById('vector-btn-guide-v')?.classList.toggle('active', !hasAngle && guideOrientation === 'v');
      render2FDieline();
    };
    const commitDraftLineFromInput = () => {
      if (!state.dieline || vectorTool !== 'line' || !vectorDraft?.point) return false;
      const fixedLen = parseOptionalPositive('vector-line-len') || 0;
      const fixedAngle = parseOptionalFinite('vector-line-angle');
      const aimPt = vectorDraft.aimPoint || vectorPointer || lastCanvas2DMouse;
      if (!aimPt || !(fixedLen > 0 || fixedAngle !== null)) return false;
      const kind = document.getElementById('vector-kind')?.value === 'fold' ? 'fold' : 'cut';
      const startP = vectorDraft.point;
      const endP = computeLineEndPoint(startP, aimPt, fixedLen, fixedAngle);
      try {
        const segLen = Math.hypot(endP.x - startP.x, endP.y - startP.y);
        const model = VectorCAD.addLine(state.dieline, startP, endP, kind);
        vectorDraft = { point: { x: endP.x, y: endP.y } };
        vectorPointer = { x: endP.x, y: endP.y };
        vectorSelection = null;
        const lInp = document.getElementById('vector-line-len');
        const aInp = document.getElementById('vector-line-angle');
        if (lInp) { lInp.value = ''; if (document.activeElement === lInp) lInp.blur?.(); }
        if (aInp) { aInp.value = ''; if (document.activeElement === aInp) aInp.blur?.(); }
        commitVectorEdit(model);
        vectorMessage(`Línea de ${segLen.toFixed(1)} mm trazada. Mueve el ratón para continuar o Esc para terminar.`);
        return true;
      } catch (err) {
        vectorMessage(err.message || String(err));
        return false;
      }
    };
    const lineLenInp = document.getElementById('vector-line-len');
    if (lineLenInp) {
      lineLenInp.oninput = () => render2FDieline();
      lineLenInp.onkeydown = (e) => {
        if (e.key === 'Enter' && vectorDraft?.point) {
          e.preventDefault();
          commitDraftLineFromInput();
        }
      };
    }
    const lineAngleInp = document.getElementById('vector-line-angle');
    if (lineAngleInp) {
      lineAngleInp.oninput = () => render2FDieline();
      lineAngleInp.onkeydown = (e) => {
        if (e.key === 'Enter' && vectorDraft?.point) {
          e.preventDefault();
          commitDraftLineFromInput();
        }
      };
    }
    const btnClearGuides = document.getElementById('vector-btn-clear-guides');
    if (btnClearGuides) btnClearGuides.onclick = () => {
      if (!state.dieline?.guides?.length) {
        vectorMessage('No hay guías que borrar.');
        return;
      }
      recordUndoState();
      state.dieline = VectorCAD.clearGuides(state.dieline);
      if (vectorSelection?.type === 'guide') vectorSelection = null;
      markModelModified();
      vectorRefreshControls();
      vectorMessage('Todas las guías eliminadas.');
    };

    // Herramienta Escalar: origen por defecto (centro del diseño) + factor de multiplicación
    const btnScaleReset = document.getElementById('vector-btn-scale-reset-origin');
    if (btnScaleReset) btnScaleReset.onclick = () => {
      vectorDraft = null;
      const originInp = document.getElementById('vector-scale-origin');
      if (originInp) originInp.value = '';
      render2FDieline();
      vectorMessage('Origen restablecido al centro del diseño.');
    };

    const applyScaleTool = () => {
      if (!state.dieline) return;
      const factorInp = document.getElementById('vector-scale-factor');
      const factor = parseMathValue(factorInp?.value);
      if (!Number.isFinite(factor) || factor <= 0) {
        vectorMessage('Introduce un factor de multiplicación válido mayor que 0.');
        return;
      }
      if (factorInp && /[+\-*/×÷()]/.test(String(factorInp.value))) factorInp.value = +factor.toFixed(4);
      const originRaw = String(document.getElementById('vector-scale-origin')?.value || '').trim();
      let origin = vectorDraft?.scaleOrigin || null;
      if (originRaw) {
        const parts = originRaw.split(/[\s;]+/).map(s => parseMathValue(s)).filter(Number.isFinite);
        if (parts.length >= 2) origin = { x: parts[0], y: parts[1] };
      }
      const selectedItems = vectorSelection?.type === 'multi' && vectorSelection.items?.length ? vectorSelection.items : null;
      try {
        const model = VectorCAD.scale(state.dieline, factor, origin, selectedItems);
        vectorSelection = null;
        vectorDraft = null;
        commitVectorEdit(model);
        if (!selectedItems) reset2DView();
        vectorMessage(`Escalado ×${+factor.toFixed(4)} aplicado.`);
      } catch (err) {
        vectorMessage(err.message || String(err));
      }
    };

    const btnApplyScale = document.getElementById('vector-btn-apply-scale');
    if (btnApplyScale) btnApplyScale.onclick = applyScaleTool;
    const btnCancelScale = document.getElementById('vector-btn-cancel-scale');
    if (btnCancelScale) btnCancelScale.onclick = () => setVectorTool('select');
    const scaleFactorInp = document.getElementById('vector-scale-factor');
    if (scaleFactorInp) scaleFactorInp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyScaleTool(); }
    };

    // Modal discreto de herramientas y manipulación de agujero/asa
    const modalClose = document.getElementById('vector-modal-close');
    if (modalClose) modalClose.onclick = () => {
      const m = document.getElementById('vector-tool-modal');
      if (m) m.hidden = true;
    };

    const circRad = document.getElementById('vector-circle-radius');
    if (circRad) circRad.oninput = e => {
      const raw = String(e.target.value ?? '').trim().replace(',', '.');
      const diam = document.getElementById('vector-circle-diam');
      if (!raw) {
        if (diam) diam.value = '';
      } else {
        const r = Number(raw);
        if (diam && Number.isFinite(r) && r > 0) diam.value = (r * 2).toFixed(1);
      }
      render2FDieline();
    };

    const circDiam = document.getElementById('vector-circle-diam');
    if (circDiam) circDiam.oninput = e => {
      const raw = String(e.target.value ?? '').trim().replace(',', '.');
      const rad = document.getElementById('vector-circle-radius');
      if (!raw) {
        if (rad) rad.value = '';
      } else {
        const d = Number(raw);
        if (rad && Number.isFinite(d) && d > 0) rad.value = (d / 2).toFixed(1);
      }
      render2FDieline();
    };

    // Mover asa o agujero con desplazamiento exacto
    const btnMoveHole = document.getElementById('vector-btn-move-hole');
    if (btnMoveHole) btnMoveHole.onclick = () => {
      if (vectorSelection?.type !== 'hole') return;
      const face = state.dieline.faces[vectorSelection.face];
      const hole = face?.holes?.[vectorSelection.index];
      if (!hole) return;
      const dx = Number(document.getElementById('vector-hole-dx')?.value) || 0;
      const dy = Number(document.getElementById('vector-hole-dy')?.value) || 0;
      if (dx === 0 && dy === 0) { vectorMessage('Indica un desplazamiento ΔX o ΔY.'); return; }
      try {
        const model = VectorCAD.moveHole(state.dieline, hole, dx, dy);
        vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage(`Agujero desplazado: ${dx} mm horizontal, ${dy} mm vertical.`);
      } catch (err) { vectorMessage(err.message || String(err)); }
    };

    // Copiar asa o agujero con desplazamiento exacto
    const btnCopyHole = document.getElementById('vector-btn-copy-hole');
    if (btnCopyHole) btnCopyHole.onclick = () => {
      if (vectorSelection?.type !== 'hole') return;
      const face = state.dieline.faces[vectorSelection.face];
      const hole = face?.holes?.[vectorSelection.index];
      if (!hole) return;
      let dx = Number(document.getElementById('vector-hole-dx')?.value) || 0;
      let dy = Number(document.getElementById('vector-hole-dy')?.value) || 0;
      if (dx === 0 && dy === 0) dx = 35;
      try {
        const model = VectorCAD.copyHole(state.dieline, hole, dx, dy);
        vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage(`Agujero copiado con éxito (+ ${dx} mm, + ${dy} mm).`);
      } catch (err) { vectorMessage(err.message || String(err)); }
    };

    // Eliminar asa o agujero completo
    const btnDelHole = document.getElementById('vector-btn-delete-hole');
    if (btnDelHole) btnDelHole.onclick = () => {
      if (vectorSelection?.type !== 'hole') return;
      const face = state.dieline.faces[vectorSelection.face];
      const hole = face?.holes?.[vectorSelection.index];
      if (!hole) return;
      try {
        const model = VectorCAD.deleteHole(state.dieline, hole);
        vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage('Agujero eliminado.');
      } catch (err) { vectorMessage(err.message || String(err)); }
    };
    function applyBoxMoveOrCopy() {
      if (vectorSelection?.type !== 'multi' || !vectorSelection?.box) {
        vectorMessage('Selecciona trazos arrastrando un rectángulo primero.');
        return;
      }
      const xyInput = document.getElementById('vector-box-xy');
      const val = xyInput ? xyInput.value.trim() : '-20 0';
      const parts = val.split(/\s+/);
      if (parts.length < 2) {
        vectorMessage('Introduce dos medidas separadas por espacio: x y (ej: -20 0)');
        return;
      }
      const userX = Number(parts[0]);
      const userY = Number(parts[1]);
      if (!Number.isFinite(userX) || !Number.isFinite(userY)) {
        vectorMessage('Medidas no válidas. Introduce dos números separados por espacio (ej: -20 0)');
        return;
      }
      // Convención de ejes solicitada:
      // x negativo: izquierda, x positivo: derecha -> dx = userX
      // y negativo: abajo, y positivo: arriba -> dy = -userY (en canvas +Y es hacia abajo)
      const dx = userX;
      const dy = -userY;
      const isCopy = document.getElementById('vector-box-is-copy')?.checked || false;

      try {
        const count = vectorSelection.items.length;
        const model = VectorCAD.stretch(state.dieline, vectorSelection.box, dx, dy, isCopy);
        vectorSelection = null;
        commitVectorEdit(model);
        vectorMessage(isCopy
          ? `Copia realizada con éxito (${count} trazos).`
          : `Líneas estiradas y desplazadas: x = ${userX} mm, y = ${userY} mm.`);
        const m = document.getElementById('vector-tool-modal');
        if (m) m.hidden = true;
      } catch (err) {
        vectorMessage(err.message || String(err));
      }
    }

    const btnApplyBox = document.getElementById('vector-btn-apply-box');
    if (btnApplyBox) btnApplyBox.onclick = applyBoxMoveOrCopy;

    const btnCancelBox = document.getElementById('vector-btn-cancel-box');
    if (btnCancelBox) btnCancelBox.onclick = () => {
      vectorSelection = null;
      vectorRefreshControls();
      const m = document.getElementById('vector-tool-modal');
      if (m) m.hidden = true;
    };

    function deleteCurrentVectorSelection() {
      if (!vectorSelection) return;
      if (vectorSelection.type === 'multi' && vectorSelection.items?.length) {
        try {
          const count = vectorSelection.items.length;
          const box = vectorSelection.box || null;
          const model = VectorCAD.deleteSegments(state.dieline, vectorSelection.items, box);
          vectorSelection = null;
          commitVectorEdit(model);
          vectorMessage(`${count} trazos eliminados.`);
        } catch (err) {
          vectorMessage(err.message || String(err));
        }
      } else if (vectorSelection.type === 'hole') {
        const face = state.dieline?.faces?.[vectorSelection.face];
        const hole = face?.holes?.[vectorSelection.index];
        if (hole) {
          try {
            const model = VectorCAD.deleteHole(state.dieline, hole);
            vectorSelection = null;
            commitVectorEdit(model);
            vectorMessage('Agujero eliminado.');
          } catch (err) {
            vectorMessage(err.message || String(err));
          }
        }
      } else if (vectorSelection.type === 'dimension' && vectorSelection.arrow) {
        recordUndoState();
        const targetArrow = vectorSelection.arrow;
        if (Array.isArray(state.dieline?.sizeArrowData)) {
          state.dieline.sizeArrowData = state.dieline.sizeArrowData.filter(a => a !== targetArrow && (targetArrow.id == null || a.id !== targetArrow.id));
        }
        if (Array.isArray(state.dieline?.outsideArrowData)) {
          state.dieline.outsideArrowData = state.dieline.outsideArrowData.filter(a => a !== targetArrow && (targetArrow.id == null || a.id !== targetArrow.id));
        }
        vectorSelection = null;
        persistDimensionAnchors();
        vectorMessage('Cota eliminada.');
      } else if (vectorSelection.type === 'guide' && vectorSelection.id) {
        recordUndoState();
        state.dieline = VectorCAD.deleteGuide(state.dieline, vectorSelection.id);
        vectorSelection = null;
        markModelModified();
        vectorMessage('Guía eliminada.');
      } else if (vectorSelection.type === 'line' || vectorSelection.kind) {
        try {
          const model = VectorCAD.erase(state.dieline, vectorSelection);
          vectorSelection = null;
          commitVectorEdit(model);
          vectorMessage('Trazo eliminado.');
        } catch (err) {
          vectorMessage(err.message || String(err));
        }
      }
      const m = document.getElementById('vector-tool-modal');
      if (m && vectorTool !== 'dimension') m.hidden = true;
      if (vectorTool === 'dimension') {
        const badge = document.getElementById('vector-dim-val-badge');
        const hint = document.getElementById('vector-dim-hint');
        if (badge) badge.textContent = 'Cota eliminada';
        if (hint) hint.textContent = "Cota borrada. Pulsa 'Añadir cota' para trazar una nueva.";
      }
      render2FDieline();
    }

    const btnDeleteBox = document.getElementById('vector-btn-delete-box');
    if (btnDeleteBox) btnDeleteBox.onclick = deleteCurrentVectorSelection;

    const btnDeleteDim = document.getElementById('vector-btn-delete-dim');
    if (btnDeleteDim) btnDeleteDim.onclick = deleteCurrentVectorSelection;

    const btnDimTypeL = document.getElementById('vector-btn-dim-type-l');
    if (btnDimTypeL) btnDimTypeL.onclick = () => selectDimType('L');
    const btnDimTypeW = document.getElementById('vector-btn-dim-type-w');
    if (btnDimTypeW) btnDimTypeW.onclick = () => selectDimType('W');
    const btnDimTypeH = document.getElementById('vector-btn-dim-type-h');
    if (btnDimTypeH) btnDimTypeH.onclick = () => selectDimType('H');
    const btnDimTypeFree = document.getElementById('vector-btn-dim-type-free');
    if (btnDimTypeFree) btnDimTypeFree.onclick = () => selectDimType('Libre');

    const btnAddDim = document.getElementById('vector-btn-add-dim');
    if (btnAddDim) {
      btnAddDim.onclick = () => {
        vectorDraft = null;
        const t = state.activeDimType || 'L';
        vectorMessage(`Pulsa en el troquel el primer punto para la cota ${t}...`);
      };
    }

    function assignSelectedDim(code) {
      if (vectorSelection?.type !== 'dimension' || !vectorSelection?.arrow) {
        vectorMessage('Selecciona una cota primero.');
        return;
      }
      recordUndoState();
      const arrow = vectorSelection.arrow;
      arrow.lineName = code;
      arrow.isMain = true;
      const val = DielineEngine.measureDimensionArrow(arrow);
      if (code === 'L') {
        state.paramL = +val.toFixed(1);
        const lInp = document.getElementById('input-length');
        if (lInp) lInp.value = state.paramL;
      } else if (code === 'W') {
        state.paramW = +val.toFixed(1);
        const wInp = document.getElementById('input-width');
        if (wInp) wInp.value = state.paramW;
      } else if (code === 'H') {
        state.paramH = +val.toFixed(1);
        const hInp = document.getElementById('input-height');
        if (hInp) hInp.value = state.paramH;
      }
      if (!Array.isArray(state.dieline.sizeArrowData)) state.dieline.sizeArrowData = [];
      state.dieline.sizeArrowData = state.dieline.sizeArrowData.filter(a => a === arrow || a.lineName !== code);
      if (!state.dieline.sizeArrowData.includes(arrow)) state.dieline.sizeArrowData.push(arrow);
      vectorSelection = null;
      persistDimensionAnchors();
      selectDimType(code);
      render2FDieline();
      vectorMessage(`Cota asignada como ${code} (${val.toFixed(1)} mm).`);
    }

    const xyInput = document.getElementById('vector-box-xy');
    if (xyInput) {
      xyInput.onkeydown = e => {
        if (e.key === 'Delete' || e.code === 'Delete' || e.key === 'Supr' || e.key === 'Del') {
          e.preventDefault();
          e.stopPropagation();
          deleteCurrentVectorSelection();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          applyBoxMoveOrCopy();
        } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'g' || e.key === 'G')) {
          e.preventDefault();
          e.stopPropagation();
          xyInput.blur();
          if (state.dieline) {
            if (!vectorEditing) toggle(true);
            setVectorTool('move');
            const originPt = lastCanvas2DMouse.over
              ? { x: lastCanvas2DMouse.x, y: lastCanvas2DMouse.y }
              : (vectorSelection?.box ? { x: (vectorSelection.box.minX + vectorSelection.box.maxX) * 0.5, y: (vectorSelection.box.minY + vectorSelection.box.maxY) * 0.5 } : { x: 0, y: 0 });
            startMoveAtPoint(originPt);
          }
        }
      };
    }

    window.addEventListener('keydown', e => {
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      const isTypingInInput = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

      if (e.key === 'Enter' && vectorEditing && vectorTool === 'pen' && vectorDraft?.penPath && !isTypingInInput) {
        e.preventDefault();
        finishActivePenPath(false);
        return;
      }

      if (e.key === 'Escape') {
        if (vectorEditing || vectorTool !== 'select' || vectorDraft || vectorSelection) {
          releaseActiveToolWithEsc();
        }
        return;
      }

      if (e.key === 'Shift' && vectorEditing && ((vectorTool === 'move' && vectorDraft?.moveRef) || (vectorTool === 'array' && vectorDraft?.arrayCenter))) {
        moveShiftHeld = true;
        scheduleRender2D(false);
      }
      if (e.key === 'Control' && vectorEditing && vectorTool === 'array' && vectorDraft?.arrayCenter) {
        moveCtrlHeld = true;
        scheduleRender2D(false);
      }

      // Ctrl + G: agrupar selección; Ctrl + Shift + G: desagrupar
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'g' || e.key === 'G') && !isTypingInInput) {
        e.preventDefault();
        if (e.shiftKey) applyUngroupSelection();
        else applyGroupSelection();
        return;
      }

      // Ctrl + Shift + S: en Paralelo activa/desactiva Repetir distancia; en Mover copia y fija la distancia para repetir
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        if (vectorEditing && vectorTool === 'parallel') {
          e.preventDefault();
          toggleParallelRepeat();
          return;
        }
        if (vectorEditing && vectorTool === 'move') {
          e.preventDefault();
          toggleMoveCopyRepeat();
          return;
        }
      }

      // Barra espaciadora:
      // - En Guía: alterna Horizontal / Vertical
      // - Con cualquier otra herramienta activa: suelta la herramienta (igual que Esc)
      // - Sin herramienta activa (Seleccionar): recupera la última herramienta utilizada
      if ((e.key === ' ' || e.code === 'Space') && !isTypingInInput) {
        if (vectorEditing && vectorTool === 'guide') {
          e.preventDefault();
          setGuideOrientation(guideOrientation === 'h' ? 'v' : 'h');
          vectorMessage(`Guía cambiada a ${guideOrientation === 'h' ? 'Horizontal' : 'Vertical'}.`);
          return;
        }
        if (vectorEditing && vectorTool === 'mirror') {
          e.preventDefault();
          setMirrorAxisOrient(mirrorAxisOrientation === 'h' ? 'v' : 'h');
          vectorMessage(`Eje de espejo cambiado a ${mirrorAxisOrientation === 'h' ? 'Horizontal' : 'Vertical'}.`);
          return;
        }
        if (vectorEditing && vectorTool !== 'select') {
          e.preventDefault();
          releaseActiveToolWithEsc();
          return;
        }
        if (lastUsedVectorTool && state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool(lastUsedVectorTool);
          vectorMessage(`Herramienta anterior recuperada (${lastUsedVectorTool}).`);
          return;
        }
      }

      // En Array tras fijar centro: teclear directamente una cifra escribe los grados de giro
      if (!e.ctrlKey && !e.metaKey && !e.altKey && vectorEditing && vectorTool === 'array' && vectorDraft?.arrayCenter && !isTypingInInput) {
        if (/^[0-9.,-]$/.test(e.key)) {
          e.preventDefault();
          const angInp = document.getElementById('vector-array-angle');
          if (angInp) {
            angInp.value = e.key === ',' ? '.' : e.key;
            angInp.focus();
            if (typeof angInp.setSelectionRange === 'function') {
              angInp.setSelectionRange(angInp.value.length, angInp.value.length);
            }
          }
          render2FDieline();
          return;
        }
      }

      // En Espejo (vertical u horizontal): teclear directamente una cifra escribe los grados del eje
      if (!e.ctrlKey && !e.metaKey && !e.altKey && vectorEditing && vectorTool === 'mirror' && !isTypingInInput) {
        if (/^[0-9.,-]$/.test(e.key)) {
          e.preventDefault();
          const angInp = document.getElementById('vector-mirror-angle');
          if (angInp) {
            angInp.value = e.key === ',' ? '.' : e.key;
            angInp.focus();
            if (typeof angInp.setSelectionRange === 'function') {
              angInp.setSelectionRange(angInp.value.length, angInp.value.length);
            }
            if (typeof angInp.oninput === 'function') angInp.oninput();
          }
          render2FDieline();
          return;
        }
      }

      // En Línea tras el 1er clic: teclear directamente una cifra escribe en Longitud (mm) manteniendo la dirección y ángulo del ratón
      if (!e.ctrlKey && !e.metaKey && !e.altKey && vectorEditing && vectorTool === 'line' && vectorDraft?.point && !isTypingInInput) {
        if (/^[0-9.,]$/.test(e.key)) {
          e.preventDefault();
          const pt = vectorPointer || lastCanvas2DMouse;
          if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
            vectorDraft.aimPoint = { x: pt.x, y: pt.y };
          }
          const lenInp = document.getElementById('vector-line-len');
          if (lenInp) {
            lenInp.value = e.key === ',' ? '.' : e.key;
            lenInp.focus();
            if (typeof lenInp.setSelectionRange === 'function') {
              lenInp.setSelectionRange(lenInp.value.length, lenInp.value.length);
            }
          }
          render2FDieline();
          return;
        }
      }

      // En Paralelo tras el 1er clic: teclear directamente un número escribe en Distancia (mm) sin pulsar Espacio
      if (!e.ctrlKey && !e.metaKey && !e.altKey && vectorEditing && vectorTool === 'parallel' && vectorDraft?.parallelRef && !isTypingInInput) {
        if (/^[0-9.,]$/.test(e.key)) {
          e.preventDefault();
          const pt = vectorPointer || lastCanvas2DMouse;
          if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
            vectorDraft.sidePoint = { x: pt.x, y: pt.y };
          }
          const distInp = document.getElementById('vector-parallel-dist');
          if (distInp) {
            distInp.value = e.key === ',' ? '.' : e.key;
            distInp.focus();
            if (typeof distInp.setSelectionRange === 'function') {
              distInp.setSelectionRange(distInp.value.length, distInp.value.length);
            }
          }
          render2FDieline();
          return;
        }
      }

      // En Mover tras agarrar un vector: teclear directamente una cifra escribe en Distancia (mm) para movimiento ortogonal
      if (!e.ctrlKey && !e.metaKey && !e.altKey && vectorEditing && vectorTool === 'move' && vectorDraft?.moveRef && !isTypingInInput) {
        if (/^[0-9.,]$/.test(e.key)) {
          e.preventDefault();
          const pt = vectorPointer || lastCanvas2DMouse;
          if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
            vectorDraft.lastCursor = { x: pt.x, y: pt.y };
          }
          const distInp = document.getElementById('vector-move-dist');
          if (distInp) {
            distInp.value = e.key === ',' ? '.' : e.key;
            distInp.focus();
            if (typeof distInp.setSelectionRange === 'function') {
              distInp.setSelectionRange(distInp.value.length, distInp.value.length);
            }
          }
          render2FDieline();
          return;
        }
      }

      // Tecla G: 1ª vez agarra la selección múltiple o el vector más cercano; 2ª vez mueve extremo; 3ª vez prolonga en su ángulo
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'g' || e.key === 'G') && !isTypingInInput) {
        if (vectorEditing && vectorTool === 'move' && vectorDraft?.moveRef) {
          e.preventDefault();
          cycleMoveMode();
          return;
        }
        const hasMultiSel = vectorSelection?.type === 'multi' && Array.isArray(vectorSelection.items) && vectorSelection.items.length > 0;
        if ((lastCanvas2DMouse.over || hasMultiSel) && state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool('move');
          const pt = lastCanvas2DMouse.over
            ? { x: lastCanvas2DMouse.x, y: lastCanvas2DMouse.y }
            : (vectorSelection?.box
                ? { x: (vectorSelection.box.minX + vectorSelection.box.maxX) * 0.5, y: (vectorSelection.box.minY + vectorSelection.box.maxY) * 0.5 }
                : { x: lastCanvas2DMouse.x, y: lastCanvas2DMouse.y });
          startMoveAtPoint(pt);
          return;
        }
      }

      // Tecla T: herramienta Trim (borra vector más cercano o solo el tramo entre cruces más próximo al cursor)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 't' || e.key === 'T') && !isTypingInInput) {
        if (lastCanvas2DMouse.over && state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool('smart-trim');
          applyCutSpanAtPoint({ x: lastCanvas2DMouse.x, y: lastCanvas2DMouse.y });
          return;
        }
      }

      // Tecla R: convierte el vector más cercano (o toda la selección/grupo activo) a magenta/rojo (#e5007d)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'r' || e.key === 'R') && !isTypingInInput) {
        if (lastCanvas2DMouse.over && state.dieline) {
          e.preventDefault();
          const selItems = getSelectedItemsForGroup();
          if (selItems.length > 0) {
            const next = VectorCAD.setSegmentsColor(state.dieline, selItems, '#e5007d');
            commitVectorEdit(next);
            vectorMessage(`Tecla R: ${selItems.length} vector(es) cambiados a magenta/rojo.`);
            return;
          }
          const hit = VectorCAD.hit(state.dieline, lastCanvas2DMouse, Infinity);
          if (hit) {
            const next = VectorCAD.setStrokeColor(state.dieline, hit, '#e5007d');
            commitVectorEdit(next);
            vectorMessage('Tecla R: vector cambiado a magenta.');
          }
          return;
        }
      }

      // Tecla B: activa la herramienta Borrar cuando el cursor está sobre el canvas
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'b' || e.key === 'B') && !isTypingInInput) {
        if (lastCanvas2DMouse.over && state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool('erase');
          return;
        }
      }

      // Tecla S: 1ª vez activa selección por rectángulo; 2ª vez conmuta 'Mismo color de trazo'
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 's' || e.key === 'S') && !isTypingInInput) {
        if (lastCanvas2DMouse.over && state.dieline) {
          e.preventDefault();
          if (vectorEditing && vectorTool === 'select' && selectBoxMode) {
            toggleSelectSameColor();
            return;
          }
          if (!vectorEditing) toggle(true);
          setVectorTool('select');
          selectBoxMode = true;
          vectorRefreshControls();
          vectorMessage('Selección por rectángulo activa (S). Arrastra un rectángulo o pulsa S otra vez para conmutar Mismo color de trazo.');
          return;
        }
      }

      // Tecla P: activa herramienta Paralelo
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'p' || e.key === 'P') && !isTypingInInput) {
        if (state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool('parallel');
          vectorMessage('Paralelo (P) activo: haz clic en una línea, círculo o guía y escribe la distancia o haz 2º clic.');
          return;
        }
      }

      // Tecla I: activa herramienta Intersección (2 clics para prolongar dos trazos hasta encontrarse)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'i' || e.key === 'I') && !isTypingInInput) {
        if (state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool('intersect');
          vectorMessage('Intersección (I) activa: haz clic cerca del primer trazo y luego cerca del segundo.');
          return;
        }
      }

      // Tecla L: activa herramienta Línea cuando el cursor está sobre el canvas
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'l' || e.key === 'L') && !isTypingInInput) {
        if (lastCanvas2DMouse.over && state.dieline) {
          e.preventDefault();
          if (!vectorEditing) toggle(true);
          setVectorTool('line');
          return;
        }
      }

      if (vectorEditing && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
        e.preventDefault();
        applyBoxMoveOrCopy();
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
        if (isTypingInInput) return;
        if (lastCanvas2DMouse.over && state.dieline) {
          const hit = VectorCAD.hit(state.dieline, lastCanvas2DMouse, Infinity);
          if (hit) {
            e.preventDefault();
            try {
              const next = VectorCAD.collide(state.dieline, hit, lastCanvas2DMouse, true);
              commitVectorEdit(next);
              vectorMessage('Tecla F: extremo más cercano prolongado hasta colisionar.');
            } catch (err) {
              vectorMessage('Tecla F: no hay colisión delante de ese extremo.');
            }
          }
        }
      }
      const isDeleteKey = e.key === 'Delete' || e.key === 'Del' || e.code === 'Delete' || e.key === 'Supr' || e.code === 'NumpadDecimal';
      if (vectorEditing && (isDeleteKey || e.key === 'Backspace')) {
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        const isEditingOtherInput = (activeTag === 'INPUT' || activeTag === 'TEXTAREA') && document.activeElement !== xyInput && e.key === 'Backspace';
        if (isEditingOtherInput) return;
        if (vectorSelection) {
          e.preventDefault();
          e.stopPropagation();
          deleteCurrentVectorSelection();
        }
      }
    });
    window.addEventListener('keyup', e => {
      if (e.key === 'Shift' && moveShiftHeld) {
        moveShiftHeld = false;
        if (vectorEditing && ((vectorTool === 'move' && vectorDraft?.moveRef) || (vectorTool === 'array' && vectorDraft?.arrayCenter))) {
          scheduleRender2D(false);
        }
      }
      if (e.key === 'Control' && moveCtrlHeld) {
        moveCtrlHeld = false;
        if (vectorEditing && vectorTool === 'array' && vectorDraft?.arrayCenter) {
          scheduleRender2D(false);
        }
      }
    });
    document.getElementById('vector-apply-kind').onclick=()=>{if(!vectorLine())return;try {const model=VectorCAD.classify(state.dieline,vectorSelection,document.getElementById('vector-kind').value==='fold'?'fold':'cut');vectorSelection=null;commitVectorEdit(model);}catch(error){vectorMessage(error.message);}};
    document.getElementById('vector-apply-hole').onclick=()=>{
      if(vectorSelection?.type!=='hole')return;
      const model=vectorClone(state.dieline),face=model.faces[vectorSelection.face],old=face.holes[vectorSelection.index],b=vectorBounds(old);
      const w=Number(document.getElementById('vector-hole-width').value),h=Number(document.getElementById('vector-hole-height').value),ow=b.maxX-b.minX,oh=b.maxY-b.minY;
      if(!(w>0&&h>0&&ow>0&&oh>0&&Number.isFinite(w)&&Number.isFinite(h))){alert('Indica medidas positivas y válidas.');return;}
      const cx=(b.minX+b.maxX)/2,cy=(b.minY+b.maxY)/2;
      const next=old.map(p=>({...p,x:cx+(p.x-cx)*w/ow,y:cy+(p.y-cy)*h/oh}));
      if(!next.every(p=>vectorInside(p,face.polygon)) || vectorEdgesCross(next,face.polygon) ||
        face.holes.some((hole,i)=>i!==vectorSelection.index && (vectorEdgesCross(next,hole) || vectorInside(next[0],hole) || vectorInside(hole[0],next)))) {
        alert('El agujero debe quedar dentro del panel y no cruzar otros agujeros.');return;
      }
      const same=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)<0.01;
      const matches=[];
      for(let i=0;i<old.length;i++){const j=(i+1)%old.length;const k=model.cutSegments.findIndex(s=>(same({x:s.x1,y:s.y1},old[i])&&same({x:s.x2,y:s.y2},old[j]))||(same({x:s.x2,y:s.y2},old[i])&&same({x:s.x1,y:s.y1},old[j])));if(k<0){alert('Este agujero no tiene un contorno de corte editable de forma segura.');return;}matches.push(k);}
      if(new Set(matches).size!==old.length){alert('No se puede modificar este contorno de forma segura.');return;}
      matches.forEach((k,i)=>{const j=(i+1)%old.length,s=model.cutSegments[k]; if(same({x:s.x1,y:s.y1},old[i])) Object.assign(s,{x1:next[i].x,y1:next[i].y,x2:next[j].x,y2:next[j].y}); else Object.assign(s,{x1:next[j].x,y1:next[j].y,x2:next[i].x,y2:next[i].y});});
      face.holes[vectorSelection.index]=next;commitVectorEdit(model);
    };
    document.getElementById('vector-undo').onclick = handleUndo;
    document.getElementById('vector-redo').onclick = handleRedo;
    const btnVecSave = document.getElementById('vector-save');
    if (btnVecSave) btnVecSave.onclick = saveCurrentProject;
  }

  const PROJECTS_KEY='troqueles-vicente-projects-v1';
  async function readProjects(){
    if(window.__TAURI__?.core?.invoke)return await window.__TAURI__.core.invoke('load_projects');
    return JSON.parse(window.localStorage.getItem(PROJECTS_KEY)||'[]');
  }
  async function saveCurrentProject(){
    if(!state.dieline)return;
    const name=prompt('Nombre del proyecto:',state.fileName.replace(/\.[^.]+$/,'')||'Mi proyecto');
    if(name===null)return;
    if(!name.trim()){alert('Escribe un nombre para el proyecto.');return;}
    const item={id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),name:name.trim().slice(0,100),geometry:vectorClone(state.dieline),artwork:state.artwork?vectorClone(state.artwork):null,boardCode:state.boardCode,boardId:state.boardId,masterFold:state.masterFold,createdAt:new Date().toISOString()};
    try {
      if(window.__TAURI__?.core?.invoke)await window.__TAURI__.core.invoke('save_project',{project:item});
      else {const projects=await readProjects();projects.unshift(item);window.localStorage.setItem(PROJECTS_KEY,JSON.stringify(projects));}
      document.getElementById('project-status').textContent='Proyecto guardado.';
      document.getElementById('vector-status').textContent='Proyecto guardado. La biblioteca no se ha modificado.';
      if(state.activeTab==='projects')await renderProjects();
    }catch(error){alert('No se pudo guardar el proyecto: '+(error.message||error));}
  }
  async function renderProjects(){
    const list=document.getElementById('project-list');list.replaceChildren();
    try{
      const projects=await readProjects();projects.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
      if(!projects.length){list.textContent='Todavía no hay proyectos guardados.';return;}
      for(const project of projects){
        const button=document.createElement('button');button.className='btn-outline';button.style.cssText='display:block;width:100%;margin:8px 0;text-align:left';button.textContent=project.name;
        button.onclick=async()=>{try{
          if(!project.geometry||!Array.isArray(project.geometry.faces)||!Array.isArray(project.geometry.cutSegments)||!Array.isArray(project.geometry.foldSegments))throw Error('El proyecto no contiene geometría válida.');
          state.activeFefcoEntry=null;state.boardCode=project.boardCode||'C1';state.caliper=UserLibrary.boardThicknessMm[state.boardCode]||1.5;state.boardId=project.boardId||state.boardId;
          if(project.geometry.faces.length)applyNewDielineModel(vectorClone(project.geometry),project.name,false,false);
          else {clearArtwork();state.fileName=project.name;state.canAddToLibrary=false;state.selectedFaceId=null;state.hingeAngles={};vectorSelection=null;vectorHistory=[];vectorRedo=[];}
          state.baseDieline=vectorClone(project.geometry);state.dieline=vectorClone(project.geometry);state.parametricDieline=state.dieline;syncParametricInputsUI(state.dieline);
          if(project.artwork?.dataUrl)await loadArtworkData(project.artwork.dataUrl,project.artwork);
          rebuild3DMesh();setMasterFold(project.masterFold??.75);render2FDieline();
          document.getElementById('project-status').textContent='Proyecto abierto: '+project.name;
        }catch(error){document.getElementById('project-status').textContent='No se pudo abrir: '+(error.message||error);}};
        list.appendChild(button);
      }
    }catch(error){document.getElementById('project-status').textContent='No se pudieron cargar los proyectos: '+(error.message||error);}
  }

  const USER_LIBRARY_KEY='troqueles-vicente-user-library-v1';
  let userLibraryModels=typeof UserLibrary!=='undefined'?UserLibrary.normalize(window.BUNDLED_USER_MODELS || []):[];
  let userLibraryReady=Promise.resolve();
  function allCatalogModels(){
    const stock=window.PACDORA_CATALOG_INDEX?.models||window.FEFCO_CATALOG||[];
    return userLibraryModels.concat(window.AUTOMOUNT_TRAYS || [], stock);
  }
  async function loadUserLibrary(){
    try{
      let result;
      if(window.__TAURI__?.core?.invoke)result=await window.__TAURI__.core.invoke('load_library_models');
      else if (/^https?:$/.test(window.location.protocol)) {
        const response = await fetch('/api/library-models');
        result = response.ok ? await response.json() : {models:JSON.parse(window.localStorage.getItem(USER_LIBRARY_KEY)||'[]'),warnings:[]};
        if(response.ok){
          const legacy=UserLibrary.normalize(JSON.parse(window.localStorage.getItem(USER_LIBRARY_KEY)||'[]'));
          for(const model of legacy){
            if(result.models.some(m=>m.num===model.num))continue;
            const migrated=await fetch('/api/library-models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(model)});
            if(!migrated.ok)throw new Error('No se pudo incorporar al proyecto el modelo del navegador: '+model.name);
            result.models.push(model);
          }
        }
      } else result={models:JSON.parse(window.localStorage.getItem(USER_LIBRARY_KEY)||'[]'),warnings:[]};
      userLibraryModels=UserLibrary.normalize([...result.models, ...(window.BUNDLED_USER_MODELS || [])]);
      if(result.warnings?.length)alert(result.warnings.join('\n'));
      if(state.activeTab==='dielines')renderDrawerCatalogList();
      if(document.getElementById('my-models-modal')?.open)renderMyModelsModalGrid();
    }catch(error){alert('No se pudo cargar tu biblioteca: '+(error.message||error));}
  }
  function initUserLibraryUI(){
    const dialog=document.getElementById('add-library-dialog'),status=document.getElementById('library-model-status');
    const profile=document.getElementById('library-model-board');
    const nameInput=document.getElementById('library-model-name');
    const overwriteRow=document.getElementById('library-model-overwrite-row');
    const overwriteChk=document.getElementById('library-model-overwrite');
    const saveBtn=document.getElementById('library-model-save');
    const showProfile=()=>{
      const mm=UserLibrary.boardThicknessMm[profile.value];
      status.textContent='Espesor: '+String(mm).replace('.',',')+' mm. Se conservan los retranqueos y tolerancias del archivo.';
    };
    const syncOverwriteUI=()=>{
      const existing=UserLibrary.findByName?UserLibrary.findByName(userLibraryModels,nameInput?.value||''):null;
      if(overwriteRow?.style) overwriteRow.style.display=existing?'flex':'none';
      if(!existing && overwriteChk) overwriteChk.checked=false;
      if(saveBtn) saveBtn.textContent=(existing && overwriteChk?.checked)?'Sobreescribir en biblioteca':'Añadir a biblioteca';
    };
    const openAddLibraryModal=()=>{
      if(!state.dieline) {
        alert('No hay ningún troquel cargado para añadir a la biblioteca.');
        return;
      }
      if(nameInput) nameInput.value=(state.fileName||'Mi troquel').replace(/\.[^.]+$/,'').slice(0,100);
      profile.value=state.boardCode||'C1';
      if(overwriteChk) overwriteChk.checked=false;
      syncOverwriteUI();
      showProfile();dialog.showModal();
    };
    const btnAddLib = document.getElementById('btn-add-library');
    if (btnAddLib) btnAddLib.onclick = openAddLibraryModal;
    const btnHeaderAdd = document.getElementById('btn-header-add-die');
    if (btnHeaderAdd) btnHeaderAdd.onclick = openAddLibraryModal;
    profile.onchange=showProfile;
    if(nameInput) nameInput.oninput=syncOverwriteUI;
    if(overwriteChk) overwriteChk.onchange=syncOverwriteUI;
    document.getElementById('library-model-cancel').onclick=()=>dialog.close();
    saveBtn.onclick=async()=>{
      const button=saveBtn;button.disabled=true;
      try{
        await userLibraryReady;
        finishPartEditing();
        const name=nameInput.value;
        const existing=UserLibrary.findByName?UserLibrary.findByName(userLibraryModels,name):null;
        const shouldOverwrite=Boolean(existing && overwriteChk?.checked);
        if(existing && !shouldOverwrite) {
          syncOverwriteUI();
          throw new Error('Ese nombre ya existe. Usa otro nombre o marca «Sobreescribir el troquel existente» para reemplazarlo.');
        }
        const thumbnail3dDataUrl=captureCurrent3DCanvasThumbnail();
        const item=UserLibrary.create(
          name,
          profile.value,
          state.dieline,
          state.fileName,
          shouldOverwrite ? existing.num : undefined,
          {thumbnail3dDataUrl}
        );
        let saved;
        if(shouldOverwrite){
          if(window.__TAURI__?.core?.invoke) saved=await window.__TAURI__.core.invoke('replace_library_model',{model:item});
          else if (/^https?:$/.test(window.location.protocol)) {
            const response = await fetch('/api/library-models', {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)});
            if (!response.ok) throw new Error((await response.json()).error || 'No se pudo sobreescribir el modelo en el proyecto.');
            saved=await response.json();
          } else {
            const nextList = userLibraryModels.map(m => Number(m.num) === Number(item.num) ? item : m);
            window.localStorage.setItem(USER_LIBRARY_KEY, JSON.stringify(nextList));
            saved={warnings:['Modelo guardado solo en este navegador. Abre la aplicación de escritorio o el servidor local para incorporarlo al proyecto.']};
          }
          const idx = userLibraryModels.findIndex(m => Number(m.num) === Number(item.num));
          if (idx >= 0) userLibraryModels[idx] = item;
          else userLibraryModels.unshift(item);
        } else {
          if(window.__TAURI__?.core?.invoke) saved=await window.__TAURI__.core.invoke('add_library_model',{model:item});
          else if (/^https?:$/.test(window.location.protocol)) {
            const response = await fetch('/api/library-models', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)});
            if (!response.ok) throw new Error((await response.json()).error || 'No se pudo guardar el modelo en el proyecto.');
            saved=await response.json();
          } else {
            window.localStorage.setItem(USER_LIBRARY_KEY,JSON.stringify([item,...userLibraryModels]));
            saved={warnings:['Modelo guardado solo en este navegador. Abre la aplicación de escritorio o el servidor local para incorporarlo al proyecto.']};
          }
          userLibraryModels.unshift(item);
        }
        catalogPreviewCache.delete(Number(item.num));
        state.activeFefcoEntry=item;state.fileName=item.name;
        setHeaderActiveModel(item.name, false);
        state.boardCode=item.boardCode;
        state.selectedBoardFilter=item.boardCode;
        state.caliper=UserLibrary.boardThicknessMm[item.boardCode]||1.5;
        state.canAddToLibrary=false;
        document.getElementById('btn-add-library')?.classList.add('hidden');
        dialog.close();rebuild3DMesh();setMasterFold(state.masterFold);updateDielineInfoUI(state.dieline);
        state.catalogCategory='user-models';state.fefcoSearch='';catalogLimit=60;
        document.getElementById('drawer-dielines-search').value='';
        document.querySelectorAll('.cat-chip').forEach(chip=>chip.classList.toggle('active',chip.getAttribute('data-cat-slug')==='user-models'));
        document.querySelectorAll('.board-pill').forEach(pill=>pill.classList.toggle('active',pill.getAttribute('data-board')===item.boardCode));
        document.querySelector('.rail-tab-btn[data-drawer-tab="dielines"]')?.click();
        renderDrawerCatalogList();
        if(saved?.warnings?.length)alert(saved.warnings.join('\n'));
      }catch(error){status.textContent=error.message||String(error);}
      finally{button.disabled=false;}
    };
  }

  const FAVORITES_KEY = 'troqueles-vicente-favorites-v1';
  function readFavoriteModels(storage) {
    try {
      const values=JSON.parse((storage||window.localStorage)?.getItem(FAVORITES_KEY)||'[]');
      return new Set(Array.isArray(values)?values.filter(id=>Number.isSafeInteger(id)&&id>0):[]);
    }catch{return new Set();}
  }
  let favoriteModelIds = readFavoriteModels();
  function toggleFavoriteModel(num) {
    const next=new Set(favoriteModelIds);
    if(next.has(num))next.delete(num);else next.add(num);
    try{window.localStorage.setItem(FAVORITES_KEY,JSON.stringify([...next]));}
    catch{alert('No se pudo guardar la selección de preferidos.');return false;}
    favoriteModelIds=next;return true;
  }
  function createFavoriteButton(item) {
    const button=document.createElement('button');button.type='button';button.className='favorite-model-button';
    const update=()=>{
      const active=favoriteModelIds.has(Number(item.num));
      button.setAttribute('aria-pressed',String(active));
      const label=(active?'Quitar de preferidos: ':'Añadir a preferidos: ')+nombreModelo(item)+' #'+item.num;
      button.setAttribute('aria-label',label);button.title=label;
      button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" fill="'+(active?'currentColor':'none')+'" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    };
    update();
    button.addEventListener('click',e=>{
      e.preventDefault();e.stopPropagation();
      if(!toggleFavoriteModel(Number(item.num)))return;
      update();
      if(state.catalogCategory==='FAVORITES')renderDrawerCatalogList();
    });
    return button;
  }

  let catalogPreviewObserver = null;
  let catalogPreviewQueue = Promise.resolve();
  const catalogPreviewCache = new Map();
  let catalogThumbRenderer = null;

  function renderDrawerCatalogList() {
    const listEl = document.getElementById('drawer-models-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    catalogPreviewObserver?.disconnect();
    const previewJobs = new WeakMap();
    const enqueue = card => {
      const item = previewJobs.get(card);
      catalogPreviewQueue = catalogPreviewQueue.then(async () => {
        if (!card.isConnected) return;
        await new Promise(resolve => setTimeout(resolve, 0));
        const flat = card.querySelector('.card-2d-canvas-wrap canvas');
        const folded = card.querySelector('.card-3d-thumb-wrap canvas');
        const cached = catalogPreviewCache.get(Number(item.num));
        if (cached) {
          for (const [target, source] of [[flat,cached.flat],[folded,cached.folded]]) {
            target.width=source.width; target.height=source.height;
            target.getContext('2d').drawImage(source,0,0);
          }
          return;
        }
        let full = item;
        if (!item.userModel && !item.bundledModel && !full.knifeData && item.shard) full = (await loadPacdoraShard(item.shard)).find(x => Number(x.num) === Number(item.num));
        if (!card.isConnected || (!item.userModel && !item.bundledModel && !full?.knifeData)) return;
        const model = item.userModel || item.bundledModel ? item.geometry : DielineEngine.buildDielineModelFromPacdora(full.knifeData, full);
        drawMiniDielinePreview(flat, model);
        if (item.thumbnail3dDataUrl) {
          await drawSaved3DThumbnail(folded, item.thumbnail3dDataUrl, model);
        } else {
          drawCatalog3DPreview(folded, model);
        }
        const copy = source => {const c=document.createElement('canvas');c.width=source.width;c.height=source.height;c.getContext('2d').drawImage(source,0,0);return c;};
        catalogPreviewCache.set(Number(item.num), {flat:copy(flat),folded:copy(folded)});
        if (catalogPreviewCache.size > 80) catalogPreviewCache.delete(catalogPreviewCache.keys().next().value);
      }).catch(error => console.error('No se pudo generar la miniatura:', item?.num, error));
    };
    if (window.IntersectionObserver) catalogPreviewObserver = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {catalogPreviewObserver.unobserve(entry.target);enqueue(entry.target);}
    }, {root:listEl, rootMargin:'120px'});

    const allModels = allCatalogModels();

    const catSlug = state.catalogCategory || 'FAVORITES';
    const selectedBoard = state.selectedBoardFilter || 'C1';
    const normalizar = value => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const q = normalizar((state.fefcoSearch || '').trim());

    const filtered = allModels.filter(m => {
      const mBoard = m.boardCode || 'C1';
      if (selectedBoard !== 'ALL' && mBoard !== selectedBoard) return false;

      const matchCat = catSlug === 'FAVORITES' ? favoriteModelIds.has(Number(m.num)) : (catSlug === 'ALL') ||
        (Array.isArray(m.modelCategories) && m.modelCategories.includes(catSlug)) ||
        (Array.isArray(m.useCategories) && m.useCategories.includes(catSlug));
      if (!matchCat) return false;
      if (!q) return true;
      const hay = normalizar(`${m.fefcoCode || ''} ${m.num} ${m.name} ${nombreModelo(m)} ${m.boardCode||'C1'}`);
      return hay.includes(q);
    });

    const slice = filtered.slice(0, catalogLimit);

    for (const item of slice) {
      const card = document.createElement('div');
      card.className = 'model-preview-card' + (state.activeFefcoEntry && Number(state.activeFefcoEntry.num) === Number(item.num) ? ' active' : '');
      const cleanDesc = nombreModelo(item);

      card.innerHTML = `
        <div class="card-split-previews">
          <div class="card-2d-canvas-wrap">
            <canvas width="120" height="72"></canvas>
          </div>
          <div class="card-3d-thumb-wrap">
            <canvas width="240" height="176" aria-label="Vista 3D del modelo"></canvas>
          </div>
        </div>
        <div class="card-model-title"></div>
        <div class="card-model-sub"></div>
      `;
      card.querySelector('.card-model-title').textContent=cleanDesc;
      const code=item.boardCode||'C1',mm=UserLibrary.boardThicknessMm[code];
      const dimensions=item.bundledModel?`Plano ${item.flatWidth}×${item.flatHeight} mm`:`${item.length}×${item.width}×${item.height} mm`;
      card.querySelector('.card-model-sub').textContent=`${item.userModel || item.bundledModel?'':'#'+item.num+' · '}${dimensions} · ${code}${mm?' · '+String(mm).replace('.',',')+' mm':''}`;
      card.title=cleanDesc+' · '+code+(item.userModel?'':' · #'+item.num);
      card.appendChild(createFavoriteButton(item));

      card.addEventListener('click', () => {
        loadFefcoModel(item, true);
      });

      listEl.appendChild(card);
      previewJobs.set(card, item);
      if (catalogPreviewObserver) catalogPreviewObserver.observe(card); else enqueue(card);
    }
    if (filtered.length > catalogLimit) {
      const more = document.createElement('button');
      more.className = 'btn-outline catalog-more';
      more.textContent = `Mostrar más (${filtered.length - catalogLimit} restantes)`;
      more.addEventListener('click', () => { catalogLimit += 60; renderDrawerCatalogList(); });
      listEl.appendChild(more);
    } else if (!filtered.length) {
      if (catSlug === 'FAVORITES' && !q) {
        listEl.textContent = 'Todavía no has marcado troqueles como preferidos en ' + selectedBoard + '.';
      } else if (selectedBoard !== 'C1') {
        listEl.textContent = `No hay troqueles guardados en ${selectedBoard} todavía. Usa «Añadir a biblioteca» para guardar troqueles aquí.`;
      } else {
        listEl.textContent = 'No se encontraron modelos.';
      }
    }
  }

  function drawMiniDielinePreview(canvas, data) {
    if (!canvas || !data) return;
    const model = data.cutSegments ? data : DielineEngine.buildDielineModelFromPacdora(data);
    const ctx = canvas.getContext('2d');
    const w = canvas.width = 240, h = canvas.height = 176;
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,w,h);
    const bounds = model.bounds, pad = 18;
    const scale = Math.min((w-pad*2)/Math.max(1,bounds.width),(h-pad*2)/Math.max(1,bounds.height));
    const ox = (w-bounds.width*scale)/2-bounds.minX*scale;
    const oy = (h-bounds.height*scale)/2-bounds.minY*scale;
    const lines = (segments, color) => {
      ctx.strokeStyle=color;ctx.lineWidth=1.4;ctx.beginPath();
      for (const s of segments) {ctx.moveTo(s.x1*scale+ox,s.y1*scale+oy);ctx.lineTo(s.x2*scale+ox,s.y2*scale+oy);}
      ctx.stroke();
    };
    lines(model.cutSegments,'#6b99ad');
    lines(model.foldSegments,'#b184a0');
  }

  function createCatalogPreviewGroup(model) {
    const root = new THREE.Group();
    const byId = new Map(model.faces.map(f=>[f.id,f]));
    const children = new Map();
    for (const h of model.hinges) {if(!children.has(h.parentFaceId))children.set(h.parentFaceId,[]);children.get(h.parentFaceId).push(h);}
    const materials = [new THREE.MeshStandardMaterial({color:0xd6b98b,roughness:0.9}),new THREE.MeshStandardMaterial({color:0xb79b73,roughness:0.95})];
    for (const material of materials) material.color.convertSRGBToLinear();
    const thickness = Math.max(0.2,Math.min(3,(model.boxDimensionsMm?.depth || 50)*0.03));
    const visited = new Set();
    let baseMesh;
    const build = (id, parent, origin) => {
      const face = byId.get(id);
      if (!face || visited.has(id)) return;
      visited.add(id);
      const shape = new THREE.Shape(face.polygon.map(p=>new THREE.Vector2(p.x,-p.y)));
      for (const hole of face.holes || []) shape.holes.push(new THREE.Path(hole.map(p=>new THREE.Vector2(p.x,-p.y))));
      const geometry = new THREE.ExtrudeGeometry(shape,{depth:thickness,bevelEnabled:false,steps:1,curveSegments:4});
      geometry.translate(-origin.x,-origin.y,-thickness/2);
      const mesh = new THREE.Mesh(geometry,materials);
      parent.add(mesh);
      if (id===model.rootFaceId) baseMesh=mesh;
      for (const h of children.get(id) || []) {
        const p1 = new THREE.Vector3(h.p1.x,-h.p1.y,0),p2 = new THREE.Vector3(h.p2.x,-h.p2.y,0);
        const pivot = new THREE.Group();pivot.position.copy(p1).sub(origin);parent.add(pivot);
        build(h.childFaceId,pivot,p1);
        // Use each model's own fold sequence, with the closure slightly open.
        let degrees = (h.defaultAngle || 0)*0.94;
        if(h.animSteps?.length) degrees=h.animSteps.reduce((sum,step)=>{
          const t=Math.max(0,Math.min(1,(0.94-step.start)/Math.max(0.00001,step.end-step.start)));
          return sum+step.deltaDeg*t*t*(3-2*t);
        },0);
        pivot.setRotationFromAxisAngle(p2.sub(p1).normalize(),-THREE.MathUtils.degToRad(degrees));
      }
    };
    const base=byId.get(model.rootFaceId);
    build(model.rootFaceId,root,new THREE.Vector3(base.centroid.x,-base.centroid.y,0));
    root.rotation.x=Math.PI/2;root.updateMatrixWorld(true);
    if(baseMesh) root.position.y=-new THREE.Box3().setFromObject(baseMesh).min.y;
    root.updateMatrixWorld(true);
    return root;
  }

  function captureCurrent3DCanvasThumbnail() {
    try {
      if (!renderer || !renderer.domElement || !scene || !camera) return null;
      renderer.render(scene, camera);
      const src = renderer.domElement;
      if (!src.width || !src.height) return null;
      const outW = 240, outH = 176;
      const tmp = document.createElement('canvas');
      tmp.width = outW;
      tmp.height = outH;
      const ctx = tmp.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
      const scale = Math.max(outW / src.width, outH / src.height);
      const drawW = src.width * scale;
      const drawH = src.height * scale;
      ctx.drawImage(src, (outW - drawW) / 2, (outH - drawH) / 2, drawW, drawH);
      return tmp.toDataURL('image/png');
    } catch (_) {
      return null;
    }
  }

  function drawSaved3DThumbnail(canvas, dataUrl, fallbackModel) {
    return new Promise(resolve => {
      if (!canvas || !dataUrl) {
        if (fallbackModel) drawCatalog3DPreview(canvas, fallbackModel);
        resolve();
        return;
      }
      const img = new Image();
      img.onload = () => {
        canvas.width = 240;
        canvas.height = 176;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 240, 176);
        const scale = Math.max(240 / img.width, 176 / img.height);
        const w = img.width * scale, h = img.height * scale;
        ctx.drawImage(img, (240 - w) / 2, (176 - h) / 2, w, h);
        resolve();
      };
      img.onerror = () => {
        if (fallbackModel) drawCatalog3DPreview(canvas, fallbackModel);
        resolve();
      };
      img.src = dataUrl;
    });
  }

  function drawCatalog3DPreview(canvas, model) {
    if (!catalogThumbRenderer) {
      catalogThumbRenderer = new THREE.WebGLRenderer({antialias:true,alpha:false,preserveDrawingBuffer:true});
      catalogThumbRenderer.setSize(240,176);
      catalogThumbRenderer.setClearColor(0xffffff,1);
      catalogThumbRenderer.outputEncoding=THREE.sRGBEncoding;
      catalogThumbRenderer.toneMapping=THREE.ACESFilmicToneMapping;
    }
    const scene = new THREE.Scene();scene.background=new THREE.Color(0xffffff);
    scene.add(new THREE.AmbientLight(0xffffff,0.65));
    const light=new THREE.DirectionalLight(0xffffff,0.75);light.position.set(1,2,3);scene.add(light);
    const group=createCatalogPreviewGroup(model);scene.add(group);
    try {
      const box=new THREE.Box3().setFromObject(group);
      const center=box.getCenter(new THREE.Vector3());
      const radius=Math.max(1,box.getSize(new THREE.Vector3()).length()/2);
      const camera=new THREE.PerspectiveCamera(35,240/176,0.1,Math.max(10000,radius*30));
      const distance=radius/Math.sin(THREE.MathUtils.degToRad(35)/2)*1.05;
      camera.position.copy(center).addScaledVector(new THREE.Vector3(0.8,0.65,1).normalize(),distance);
      camera.lookAt(center);
      catalogThumbRenderer.render(scene,camera);
      canvas.width=240;canvas.height=176;
      canvas.getContext('2d').drawImage(catalogThumbRenderer.domElement,0,0);
    } finally {
      const materials=new Set();
      group.traverse(obj=>{if(obj.geometry)obj.geometry.dispose();if(obj.material)for(const mat of Array.isArray(obj.material)?obj.material:[obj.material])materials.add(mat);});
      for(const mat of materials)mat.dispose();
      scene.remove(group);
    }
  }

  function initFefcoCatalogUI() {
    const pacIndex = window.PACDORA_CATALOG_INDEX;
    const allModels = (pacIndex && Array.isArray(pacIndex.models))
      ? pacIndex.models
      : (window.FEFCO_CATALOG || []);

    const byModelsCats = (pacIndex && pacIndex.byModels) || [];
    const byUsesCats = (pacIndex && pacIndex.byUses) || [];

    state.catalogCategory = state.catalogCategory || 'ALL';
    state.catalogPage = 1;
    const PAGE_SIZE = 48;

    const catSelect = document.getElementById('pacdora-category-select');
    const quickSel = document.getElementById('fefco-quick-select');

    const getModelsForCategory = (catSlug) => {
      if (!catSlug || catSlug === 'ALL') return allModels;
      return allModels.filter(m =>
        (Array.isArray(m.modelCategories) && m.modelCategories.includes(catSlug)) ||
        (Array.isArray(m.useCategories) && m.useCategories.includes(catSlug))
      );
    };

    const populateQuickSelect = (catSlug) => {
      if (!quickSel) return;
      quickSel.innerHTML = '';
      const svgOpt = document.createElement('option');
      svgOpt.value = '__SVG__';
      svgOpt.textContent = '📄 Troquel .SVG Personalizado (b1 caja americana.svg)';
      quickSel.appendChild(svgOpt);

      const list = getModelsForCategory(catSlug);
      // Mostrar hasta 300 en el desplegable rápido o todos los de la categoría seleccionada
      const slice = catSlug === 'ALL' ? list.slice(0, 250) : list;
      for (const item of slice) {
        const opt = document.createElement('option');
        opt.value = String(item.num);
        const prefix = item.fefcoCode ? `${item.fefcoCode} (#${item.num})` : `#${item.num}`;
        opt.textContent = `${prefix} — ${item.name.replace(/FEFCO\s*\d+\s*/i, '').replace(/dieline/i, '').trim()} (${item.length}×${item.width}×${item.height}mm)`;
        quickSel.appendChild(opt);
      }
      if (state.activeFefcoEntry) {
        quickSel.value = String(state.activeFefcoEntry.num);
      }
    };

    if (catSelect) {
      catSelect.innerHTML = '';
      const allOpt = document.createElement('option');
      allOpt.value = 'ALL';
      allOpt.textContent = `🌐 Todas las Categorías (${allModels.length} modelos)`;
      catSelect.appendChild(allOpt);

      if (byModelsCats.length > 0) {
        const grpM = document.createElement('optgroup');
        grpM.label = '📦 By Models (Por Estructura de Caja)';
        for (const c of byModelsCats) {
          const opt = document.createElement('option');
          opt.value = c.slug;
          opt.textContent = `${c.labelEs} (${c.count})`;
          grpM.appendChild(opt);
        }
        catSelect.appendChild(grpM);
      }

      if (byUsesCats.length > 0) {
        const grpU = document.createElement('optgroup');
        grpU.label = '🏷️ By Uses (Por Uso / Sector)';
        for (const c of byUsesCats) {
          const opt = document.createElement('option');
          opt.value = c.slug;
          opt.textContent = `${c.labelEs} (${c.count})`;
          grpU.appendChild(opt);
        }
        catSelect.appendChild(grpU);
      }

      catSelect.value = 'fefco-box-templates';
      populateQuickSelect('fefco-box-templates');

      catSelect.addEventListener('change', (e) => {
        const slug = e.target.value;
        state.catalogCategory = slug;
        state.catalogPage = 1;
        populateQuickSelect(slug);
      });
    } else {
      populateQuickSelect('ALL');
    }

    if (quickSel) {
      quickSel.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val === '__SVG__') {
          if (window.ARTIOS_DEFAULT_SVG) {
            loadSVGString(window.ARTIOS_DEFAULT_SVG, 'b1 caja americana.svg', true);
          }
          return;
        }
        const entry = allModels.find(x => String(x.num) === val);
        if (entry) loadFefcoModel(entry, true);
      });
    }

    const modalBackdrop = document.getElementById('fefco-modal-backdrop');
    const openBtn1 = document.getElementById('btn-open-fefco-catalog');
    const openBtn2 = document.getElementById('btn-sidebar-fefco');
    const closeBtn = document.getElementById('btn-close-fefco-modal');
    const searchInput = document.getElementById('fefco-search-input');
    const navEl = document.getElementById('pacdora-category-nav');
    const gridEl = document.getElementById('fefco-catalog-grid');
    const countPill = document.getElementById('pacdora-result-count');
    const pageInfoEl = document.getElementById('pacdora-page-info');
    const prevBtn = document.getElementById('btn-catalog-prev');
    const nextBtn = document.getElementById('btn-catalog-next');

    const renderCategorySidebar = () => {
      if (!navEl) return;
      navEl.innerHTML = '';

      const makeItem = (slug, label, count) => {
        const btn = document.createElement('button');
        btn.className = 'pacdora-nav-item' + (state.catalogCategory === slug ? ' active' : '');
        btn.innerHTML = `
          <span>${label}</span>
          <span class="pacdora-nav-count">${count}</span>
        `;
        btn.addEventListener('click', () => {
          state.catalogCategory = slug;
          state.catalogPage = 1;
          if (catSelect) {
            catSelect.value = slug;
            populateQuickSelect(slug);
          }
          renderCategorySidebar();
          renderCatalogGrid();
        });
        return btn;
      };

      navEl.appendChild(makeItem('ALL', '🌐 All Dielines (Todos)', allModels.length));

      if (byModelsCats.length > 0) {
        const h1 = document.createElement('div');
        h1.className = 'pacdora-nav-group-title';
        h1.textContent = '📦 By Models (21 Categorías)';
        navEl.appendChild(h1);
        for (const c of byModelsCats) {
          navEl.appendChild(makeItem(c.slug, `# ${c.name}`, c.count));
        }
      }

      if (byUsesCats.length > 0) {
        const h2 = document.createElement('div');
        h2.className = 'pacdora-nav-group-title';
        h2.textContent = '🏷️ By Uses (16 Sectores)';
        navEl.appendChild(h2);
        for (const c of byUsesCats) {
          navEl.appendChild(makeItem(c.slug, `# ${c.name}`, c.count));
        }
      }
    };

    const getFilteredModels = () => {
      const q = (state.fefcoSearch || '').trim().toLowerCase();
      const base = getModelsForCategory(state.catalogCategory);
      if (!q) return base;
      return base.filter(item => {
        const hay = `${item.fefcoCode || ''} ${item.num} ${item.name}`.toLowerCase();
        return hay.includes(q);
      });
    };

    const renderCatalogGrid = () => {
      if (!gridEl) return;
      gridEl.innerHTML = '';
      const filtered = getFilteredModels();
      const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
      if (state.catalogPage > totalPages) state.catalogPage = totalPages;
      if (state.catalogPage < 1) state.catalogPage = 1;

      if (countPill) countPill.textContent = `${filtered.length.toLocaleString()} modelos`;
      if (pageInfoEl) pageInfoEl.textContent = `Pág. ${state.catalogPage} / ${totalPages}`;
      if (prevBtn) prevBtn.disabled = state.catalogPage <= 1;
      if (nextBtn) nextBtn.disabled = state.catalogPage >= totalPages;

      const startIdx = (state.catalogPage - 1) * PAGE_SIZE;
      const pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);

      // Agrupar por shard para cargar bajo demanda las geometrías vectoriales de las tarjetas visibles
      const shardsNeeded = new Set();
      for (const item of pageItems) {
        if (item.shard) shardsNeeded.add(item.shard);
      }

      const cardCanvasMap = new Map();

      for (const item of pageItems) {
        const card = document.createElement('div');
        card.className = 'fefco-card' + (state.activeFefcoEntry && Number(state.activeFefcoEntry.num) === Number(item.num) ? ' active' : '');
        const cleanDesc = item.name.replace(/FEFCO\s*\d+\s*/i, '').replace(/dieline/i, '').trim();
        const badgeText = item.fefcoCode ? item.fefcoCode : `MOD #${item.num}`;

        card.innerHTML = `
          <div class="fefco-card-preview">
            <canvas width="210" height="112"></canvas>
          </div>
          <div class="fefco-card-top">
            <span class="fefco-code-badge">${badgeText}</span>
            <span class="fefco-num-badge">#${item.num}</span>
          </div>
          <div class="fefco-card-title">${cleanDesc || item.name}</div>
          <div class="fefco-card-dims">
            <span>${item.length} × ${item.width} × ${item.height} mm</span>
            <span>${item.facesCount || (item.knifeData ? item.knifeData.faces.length : '1:1')} caras</span>
          </div>
        `;
        const cvs = card.querySelector('canvas');
        cardCanvasMap.set(Number(item.num), cvs);

        if (item.knifeData && item.knifeData.faces) {
          drawMiniDielinePreview(cvs, item.knifeData);
        }

        card.addEventListener('click', () => {
          if (modalBackdrop) modalBackdrop.classList.add('hidden');
          loadFefcoModel(item, true);
        });
        gridEl.appendChild(card);
      }

      gridEl.scrollTop = 0;

      // Cargar asíncronamente los archivos modulares necesarios para dibujar el plano vectorial 2D en cada tarjeta visible
      for (const shardKey of shardsNeeded) {
        loadPacdoraShard(shardKey).then(shardList => {
          for (const fullItem of shardList) {
            const cvs = cardCanvasMap.get(Number(fullItem.num));
            if (cvs && fullItem.knifeData) {
              drawMiniDielinePreview(cvs, fullItem.knifeData);
            }
          }
        });
      }
    };

    const openModal = () => {
      if (!modalBackdrop) return;
      modalBackdrop.classList.remove('hidden');
      renderCategorySidebar();
      renderCatalogGrid();
    };

    if (openBtn1) openBtn1.addEventListener('click', openModal);
    if (openBtn2) openBtn2.addEventListener('click', openModal);
    if (closeBtn) closeBtn.addEventListener('click', () => modalBackdrop.classList.add('hidden'));
    if (modalBackdrop) {
      modalBackdrop.addEventListener('click', (e) => {
        if (e.target === modalBackdrop) modalBackdrop.classList.add('hidden');
      });
    }
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.fefcoSearch = e.target.value;
        state.catalogPage = 1;
        renderCatalogGrid();
      });
    }
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        if (state.catalogPage > 1) {
          state.catalogPage--;
          renderCatalogGrid();
        }
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        state.catalogPage++;
        renderCatalogGrid();
      });
    }
  }

  function openDxfImport(text, filename) {
    try {
      const cad=CadIO.parse(text),dialog=document.getElementById('cad-import-dialog');
      const list=document.getElementById('cad-layer-roles'),status=document.getElementById('cad-import-status');
      list.replaceChildren();status.textContent='';
      document.getElementById('cad-unit-scale').value=cad.mmPerUnit||1;
      document.getElementById('cad-import-summary').textContent=(cad.mmPerUnit?'Unidades detectadas.':'El archivo no declara unidades: confirma la escala (1 = mm; 10 = cm; 25,4 = pulgadas).')+' '+cad.warnings.join(' ');
      const roles={};
      for(const group of cad.groups){
        const row=document.createElement('label');row.className='cad-layer-row';
        const title=document.createElement('span');title.textContent=group.layer+' · color '+group.color+' · '+group.polylines.length+' trazados';
        const select=document.createElement('select');select.setAttribute('aria-label','Tipo de línea de '+group.layer);
        for(const [value,label]of [['cut','Corte'],['fold','Hendido'],['ignore','Ignorar']]){const option=document.createElement('option');option.value=value;option.textContent=label;select.appendChild(option);}
        select.value=group.role;roles[group.id]=group.role;select.onchange=()=>{roles[group.id]=select.value;};row.append(title,select);list.appendChild(row);
      }
      document.getElementById('cad-import-cancel').onclick=()=>dialog.close();
      document.getElementById('cad-import-apply').onclick=async()=>{
        try{
          const svg=CadIO.toSvg(cad,roles,Number(document.getElementById('cad-unit-scale').value));
          const parsed=DielineEngine.parseSVGDieline(svg);
          const report=DielineEngine.inspectOpenEndpoints(parsed.cutSegmentsMm,parsed.foldSegmentsMm);
          let shouldRepair=false;
          if(report.totalLoose>0 && hasInteractiveRepairModal()){
            dialog.close();
            shouldRepair=await promptOpenEndpointsRepair(report);
          }
          const finalParsed=shouldRepair?applyRepairedParsedSegments(parsed):parsed;
          const model=DielineEngine.buildDielineModelFromParsed(finalParsed);
          if(!model.faces.length)throw new Error('No se encontraron paneles cerrados. Revisa los cortes y los hendidos.');
          model.boxDimensionsMm=DielineEngine.dimensionsFromBase(model);
          state.svgText=svg;state.activeFefcoEntry=null;
          state.boardCode='C1';state.caliper=1.5;
          applyNewDielineModel(model,filename,true,true);
          if(shouldRepair){state.isModelModified=true;updateHeaderActiveModelUI();}
          if(dialog.open)dialog.close();
          if(model.hinges.length<model.faces.length-1)document.getElementById('param-sync-status').textContent='DXF abierto · hay paneles sin unión: revisa los hendidos';
        }catch(error){if(!dialog.open)dialog.showModal();status.textContent=error.message;}
      };
      dialog.showModal();
    }catch(error){alert('No se pudo abrir el DXF: '+error.message);}
  }

  let artworkImage=null,artworkCanvas=null,artworkTextureCanvas=null,artworkDrag=null,artworkFrame=0;
  const artworkImageCache=new Map();
  let nextArtworkLayerId=1;
  function getArtworkList(){
    if(state.artworks&&state.artworks.length)return state.artworks;
    return state.artwork?[state.artwork]:[];
  }
  function setActiveArtworkIndex(index){
    if(!state.artworks.length){state.activeArtworkIndex=-1;state.artwork=null;artworkImage=null;return;}
    const clamped=Math.max(0,Math.min(state.artworks.length-1,index));
    state.activeArtworkIndex=clamped;
    state.artwork=state.artworks[clamped];
    artworkImage=artworkImageCache.get(state.artwork.dataUrl)||artworkImage;
    syncArtworkControls();
  }
  function clearArtwork(){
    state.artwork=null;state.artworks=[];state.activeArtworkIndex=-1;state.artworkEditing=false;artworkImage=null;artworkCanvas=null;artworkTextureCanvas=null;
    state.customArtworkTex?.dispose();state.customArtworkTex=null;
    document.getElementById('btn-art-settings')?.classList.add('hidden');
    document.getElementById('art-options-dialog')?.close();
  }
  function artworkTargetBounds(){
    if(state.artwork?.scope==='face')return state.dieline.faces.find(f=>f.id===state.artwork.faceId)?.bounds||state.dieline.bounds;
    return state.dieline.bounds;
  }
  function fitArtwork(){
    if(!state.artwork||!artworkImage)return;
    Object.assign(state.artwork,ArtworkLayout.fit(artworkTargetBounds(),artworkImage.naturalWidth,artworkImage.naturalHeight));
    state.artwork.baseWidth=state.artwork.width;state.artwork.baseHeight=state.artwork.height;
    syncArtworkControls();scheduleArtworkRefresh();
  }
  function drawArtworkLayerOnWorldCtx(ctx,layout,img,model,onlyFaceId=null){
    if(!layout||!img)return;
    if(onlyFaceId!==null&&layout.scope==='face'&&layout.faceId!==onlyFaceId)return;
    ctx.save();
    if(onlyFaceId===null&&layout.scope==='face'){
      const face=model.faces.find(f=>f.id===layout.faceId);
      ctx.beginPath();
      if(face)for(const ring of [face.polygon,...(face.holes||[])]){ring.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();}
      ctx.clip('evenodd');
    }
    ctx.globalCompositeOperation=layout.blendMode==='multiply'?'multiply':'source-over';
    ctx.translate(layout.centerX,layout.centerY);ctx.rotate((layout.rotation||0)*Math.PI/180);ctx.scale(layout.mirrorX?-1:1,layout.mirrorY?-1:1);
    ctx.globalAlpha=layout.opacity??1;
    ctx.drawImage(img,-layout.width/2,-layout.height/2,layout.width,layout.height);
    ctx.restore();
  }
  function refreshArtworkAtlas(model){
    mark3DDirty();
    const layers=getArtworkList();
    if(!model||!layers.length)return;
    const bounds=model.bounds,ratio=Math.min(2048/Math.max(bounds.width,bounds.height),8);
    const width=Math.max(1,Math.round(bounds.width*ratio)),height=Math.max(1,Math.round(bounds.height*ratio));
    artworkCanvas=artworkCanvas||document.createElement('canvas');artworkTextureCanvas=artworkTextureCanvas||document.createElement('canvas');
    for(const canvas of [artworkCanvas,artworkTextureCanvas]){canvas.width=width;canvas.height=height;}
    const sx=width/bounds.width,sy=height/bounds.height,tx=-bounds.minX*sx,ty=-bounds.minY*sy;
    const ctx=artworkCanvas.getContext('2d');
    ctx.setTransform(sx,0,0,sy,tx,ty);
    for(const layer of layers){
      const img=artworkImageCache.get(layer.dataUrl)||artworkImage;
      drawArtworkLayerOnWorldCtx(ctx,layer,img,model,null);
    }
    const textureCtx=artworkTextureCanvas.getContext('2d'), board=resolveMaterialFinish(state.boardId);
    textureCtx.setTransform(1,0,0,1,0,0);
    textureCtx.globalCompositeOperation='source-over';
    textureCtx.fillStyle='#'+board.colorHex.toString(16).padStart(6,'0');
    textureCtx.fillRect(0,0,width,height);
    // Componer cada capa directamente sobre el cartón para que 'multiply' funda los blancos con el color del cartón
    textureCtx.setTransform(sx,0,0,sy,tx,ty);
    for(const layer of layers){
      const img=artworkImageCache.get(layer.dataUrl)||artworkImage;
      drawArtworkLayerOnWorldCtx(textureCtx,layer,img,model,null);
    }
    textureCtx.setTransform(1,0,0,1,0,0);
    if(!state.customArtworkTex){
      state.customArtworkTex=new THREE.CanvasTexture(artworkTextureCanvas);
      state.customArtworkTex.encoding=THREE.sRGBEncoding;
      state.customArtworkTex.wrapS=state.customArtworkTex.wrapT=THREE.ClampToEdgeWrapping;
      if(renderer)state.customArtworkTex.anisotropy=renderer.capabilities.getMaxAnisotropy();
    }
    state.customArtworkTex.image=artworkTextureCanvas;state.customArtworkTex.needsUpdate=true;
  }
  function drawArtwork2D(ctx,tf,model){
    const layers=getArtworkList();
    if(!layers.length)return;
    for(const face of model.faces){
      ctx.save();ctx.beginPath();
      for(const ring of [face.polygon,...(face.holes||[])]){ring.forEach((p,i)=>i?ctx.lineTo(tf.toScreenX(p.x),tf.toScreenY(p.y)):ctx.moveTo(tf.toScreenX(p.x),tf.toScreenY(p.y)));ctx.closePath();}
      ctx.clip('evenodd');
      ctx.save();
      ctx.translate(tf.toScreenX(0),tf.toScreenY(0));
      ctx.scale(tf.scale,tf.scale);
      for(const layer of layers){
        const img=artworkImageCache.get(layer.dataUrl)||artworkImage;
        drawArtworkLayerOnWorldCtx(ctx,layer,img,model,face.id);
      }
      ctx.restore();
      ctx.restore();
    }
    if(state.artworkEditing){
      for(const layer of layers){
        const isActive=layer===state.artwork;
        ctx.save();ctx.setLineDash([5,4]);ctx.lineWidth=isActive?1.8:1.1;ctx.strokeStyle=isActive?'#0788c6':'rgba(7,136,198,0.45)';ctx.beginPath();
        ArtworkLayout.corners(layer).forEach((p,i)=>i?ctx.lineTo(tf.toScreenX(p.x),tf.toScreenY(p.y)):ctx.moveTo(tf.toScreenX(p.x),tf.toScreenY(p.y)));ctx.closePath();ctx.stroke();ctx.restore();
      }
    }
  }
  function scheduleArtworkRefresh(){
    if(!artworkFrame)artworkFrame=requestAnimationFrame(()=>{artworkFrame=0;refreshArtworkAtlas(state.dieline);render2FDieline();});
  }
  async function loadImageFromDataUrl(dataUrl){
    if(artworkImageCache.has(dataUrl))return artworkImageCache.get(dataUrl);
    const image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('No se pudo leer la imagen.'));img.src=dataUrl;});
    artworkImageCache.set(dataUrl,image);
    return image;
  }
  async function loadArtworkData(dataUrl,saved=null){
    const image=await loadImageFromDataUrl(dataUrl);
    if(!state.dieline)throw new Error('Abre primero un troquel.');
    artworkImage=image;
    const fit=ArtworkLayout.fit(state.dieline.bounds,image.naturalWidth,image.naturalHeight);
    const layer=saved
      ? {...saved,dataUrl,id:saved.id||nextArtworkLayerId++,blendMode:saved.blendMode||'normal'}
      : {...fit,id:nextArtworkLayerId++,dataUrl,scope:'all',faceId:state.selectedFaceId,baseWidth:fit.width,baseHeight:fit.height,blendMode:'normal'};
    state.artworks=[layer];
    state.activeArtworkIndex=0;
    state.artwork=layer;
    refreshArtworkAtlas(state.dieline);rebuild3DMesh();setMasterFold(state.masterFold);render2FDieline();
    document.getElementById('btn-art-settings')?.classList.remove('hidden');
  }
  async function restoreArtworkLayers(savedLayers,activeIdx=0){
    if(!savedLayers||!savedLayers.length||!state.dieline)return;
    for(const item of savedLayers){
      if(item?.dataUrl)await loadImageFromDataUrl(item.dataUrl);
    }
    state.artworks=savedLayers.map(item=>({...item,id:item.id||nextArtworkLayerId++,blendMode:item.blendMode||'normal'}));
    state.activeArtworkIndex=Math.max(0,Math.min(state.artworks.length-1,activeIdx>=0?activeIdx:0));
    state.artwork=state.artworks[state.activeArtworkIndex];
    artworkImage=artworkImageCache.get(state.artwork.dataUrl)||null;
    refreshArtworkAtlas(state.dieline);rebuild3DMesh();setMasterFold(state.masterFold);render2FDieline();
    document.getElementById('btn-art-settings')?.classList.remove('hidden');
  }
  function duplicateActiveArtwork(){
    if(!state.artwork||!state.dieline)return;
    const source=state.artwork;
    const offset=Math.max(10,Math.min(30,Math.min(source.width,source.height)*0.15));
    const copy={...source,id:nextArtworkLayerId++,centerX:source.centerX+offset,centerY:source.centerY+offset};
    if(!state.artworks.length)state.artworks=[source];
    state.artworks.push(copy);
    state.activeArtworkIndex=state.artworks.length-1;
    state.artwork=copy;
    artworkImage=artworkImageCache.get(copy.dataUrl)||artworkImage;
    state.artworkEditing=true;
    syncArtworkControls();
    refreshArtworkAtlas(state.dieline);
    render2FDieline();
  }
  function deleteActiveArtwork(){
    if(!state.artworks.length){clearArtwork();rebuild3DMesh();setMasterFold(state.masterFold);render2FDieline();return;}
    state.artworks.splice(state.activeArtworkIndex,1);
    if(!state.artworks.length){
      clearArtwork();
      rebuild3DMesh();setMasterFold(state.masterFold);render2FDieline();
      return;
    }
    setActiveArtworkIndex(Math.min(state.activeArtworkIndex,state.artworks.length-1));
    refreshArtworkAtlas(state.dieline);
    render2FDieline();
  }
  async function pasteArtworkFromClipboard(event) {
    if (event.defaultPrevented) return;
    const target = event.target || document.activeElement;
    if (target?.isContentEditable || target?.closest?.('input, textarea, [role="textbox"]')) return;
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    let image = null;
    for (const item of Array.from(clipboard.items || [])) {
      if (item.kind === 'file' && /^image\//i.test(item.type)) {
        image = item.getAsFile();
        if (image) break;
      }
    }
    if (!image) image = Array.from(clipboard.files || []).find(file => /^image\//i.test(file.type));
    if (!image) return;
    // Use the user-initiated paste event: no background clipboard reads or permissions.
    event.preventDefault();
    await applyCustomArtworkFile(image);
  }
  window.addEventListener('paste', pasteArtworkFromClipboard);

  async function applyCustomArtworkFile(file){
    try{
      const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file);});
      await loadArtworkData(dataUrl);
      state.artworkEditing=true;state.toolMode='select';vectorDraft=null;vectorSelection=null;
      openArtworkOptions();render2FDieline();
    }catch(error){alert('No se pudo cargar el arte: '+(error.message||error));}
  }
  function syncArtworkControls(){
    if(!state.artwork||!state.dieline)return;
    const layout=state.artwork,bounds=artworkTargetBounds(),centerX=bounds.minX+bounds.width/2,centerY=bounds.minY+bounds.height/2;
    const set=(id,value)=>{const el=document.getElementById(id);if(el&&el!==document.activeElement)el.value=Number(value.toFixed(3));};
    set('art-scale',layout.width/(layout.baseWidth||layout.width)*100);set('art-scale-num',layout.width/(layout.baseWidth||layout.width)*100);
    set('art-x',layout.centerX-centerX);set('art-y',layout.centerY-centerY);set('art-angle',layout.rotation);set('art-angle-num',layout.rotation);
    const layerSelect=document.getElementById('art-layer-select');
    if(layerSelect){
      const layers=getArtworkList();
      layerSelect.innerHTML='';
      layers.forEach((item,idx)=>{
        const opt=document.createElement('option');
        opt.value=String(idx);
        opt.textContent=idx===0?'Imagen 1':`Copia ${idx+1}`;
        layerSelect.appendChild(opt);
      });
      layerSelect.value=String(Math.max(0,state.activeArtworkIndex));
    }
    const scopeEl=document.getElementById('art-scope');if(scopeEl)scopeEl.value=layout.scope;
    const mxEl=document.getElementById('art-mirror-x');if(mxEl)mxEl.checked=!!layout.mirrorX;
    const myEl=document.getElementById('art-mirror-y');if(myEl)myEl.checked=!!layout.mirrorY;
    const mulEl=document.getElementById('art-multiply');if(mulEl)mulEl.checked=layout.blendMode==='multiply';
    const dragEl=document.getElementById('art-drag');if(dragEl)dragEl.setAttribute('aria-pressed',String(state.artworkEditing));
  }
  function openArtworkOptions(){if(!state.artwork)return;syncArtworkControls();const dialog=document.getElementById('art-options-dialog');if(dialog&&!dialog.open)dialog.show();}
  function initArtworkControls(){
    const close=()=>{state.artworkEditing=false;artworkDrag=null;document.getElementById('art-options-dialog').close();render2FDieline();};
    document.getElementById('art-options-close').onclick=close;document.getElementById('art-options-done').onclick=close;
    document.getElementById('art-fit').onclick=fitArtwork;
    const layerSelect=document.getElementById('art-layer-select');
    if(layerSelect)layerSelect.onchange=e=>{setActiveArtworkIndex(Number(e.target.value));render2FDieline();};
    const dupBtn=document.getElementById('art-duplicate');
    if(dupBtn)dupBtn.onclick=duplicateActiveArtwork;
    const delBtn=document.getElementById('art-delete-copy');
    if(delBtn)delBtn.onclick=deleteActiveArtwork;
    document.getElementById('art-scope').onchange=e=>{if(!state.artwork)return;state.artwork.scope=e.target.value;state.artwork.faceId=state.selectedFaceId;fitArtwork();};
    for(const id of ['art-scale','art-scale-num','art-x','art-y','art-angle','art-angle-num'])document.getElementById(id).addEventListener('input',e=>{
      if(!state.artwork||e.target.value==='')return;
      const value=Number(e.target.value);if(!Number.isFinite(value))return;
      const layout=state.artwork,bounds=artworkTargetBounds();
      if(id.startsWith('art-scale')){const scale=Math.max(1,Math.min(1000,value))/100;layout.width=layout.baseWidth*scale;layout.height=layout.baseHeight*scale;}
      else if(id==='art-x')layout.centerX=bounds.minX+bounds.width/2+value;
      else if(id==='art-y')layout.centerY=bounds.minY+bounds.height/2+value;
      else layout.rotation=Math.max(-180,Math.min(180,value));
      syncArtworkControls();scheduleArtworkRefresh();
    });
    for(const [id,key] of [['art-mirror-x','mirrorX'],['art-mirror-y','mirrorY']])document.getElementById(id).onchange=e=>{if(state.artwork){state.artwork[key]=e.target.checked;scheduleArtworkRefresh();}};
    const mulEl=document.getElementById('art-multiply');
    if(mulEl)mulEl.onchange=e=>{if(state.artwork){state.artwork.blendMode=e.target.checked?'multiply':'normal';scheduleArtworkRefresh();}};
    document.getElementById('art-drag').onclick=()=>{state.artworkEditing=!state.artworkEditing;syncArtworkControls();render2FDieline();};
  }

  function updatePlayButtonUI() {
    const playBtn = document.getElementById('btn-play-fold');
    if (!playBtn) return;
    playBtn.innerHTML = state.isPlaying
      ? '⏸ Pausar Animación'
      : '▶ Animar Plegado 3D';
    playBtn.classList.toggle('playing', state.isPlaying);
  }

  function updateBoardBadgeUI(board) {
    const fluteEl = document.getElementById('board-flute-code');
    const lossEl = document.getElementById('board-loss-gain');
    const texEl = document.getElementById('board-tex-info');
    if (fluteEl) fluteEl.textContent = `Onda ${board.flute} (${board.grammage} g/m²)`;
    if (lossEl) lossEl.textContent = `-${board.insideLoss} / +${board.outsideGain} mm`;
    if (texEl) texEl.textContent = board.surfaceTex ? `${board.surfaceTex} + ${board.edgeTex}` : 'Color liso';
  }

  function updateDielineInfoUI(model) {
    const setTxt = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };

    const dims = model.boxDimensionsMm || { length: 315, width: 202, depth: 62 };
    const numId = (model.pacdoraMeta && model.pacdoraMeta.num) ? model.pacdoraMeta.num : 'SVG';
    setTxt('info-model-id', String(numId));

    // Manufacturing: L × W × H mm
    setTxt('info-dim-mfg', `${dims.length} × ${dims.width} × ${dims.depth} mm`);

    // Inner & Outer
    const innerDims = (model.solverDimensions && model.solverDimensions.inner)
      ? `${model.solverDimensions.inner.L ?? model.solverDimensions.inner.length} × ${model.solverDimensions.inner.W ?? model.solverDimensions.inner.width} × ${model.solverDimensions.inner.H ?? model.solverDimensions.inner.height} mm`
      : 'No disponible';
    setTxt('info-dim-inner', innerDims);

    const outerDims = (model.solverDimensions && model.solverDimensions.outer)
      ? `${model.solverDimensions.outer.L ?? model.solverDimensions.outer.length} × ${model.solverDimensions.outer.W ?? model.solverDimensions.outer.width} × ${model.solverDimensions.outer.H ?? model.solverDimensions.outer.height} mm`
      : 'No disponible';
    setTxt('info-dim-outer', outerDims);

    // Dieline statistics
    const bw = model.bounds ? model.bounds.width.toFixed(1) : '578';
    const bh = model.bounds ? model.bounds.height.toFixed(1) : '590';
    setTxt('info-stat-area', `${bw} × ${bh} mm`);

    const cutL = (model.totalCutLengthMm ?? 0).toFixed(2);
    setTxt('info-stat-cut', `${cutL} mm`);

    const creaseL = (model.totalFoldLengthMm ?? 0).toFixed(1);
    setTxt('info-stat-crease', `${creaseL} mm`);

    selectFace(model.rootFaceId);
  }

  function buildHingeSlidersUI(model) {
    const list = document.getElementById('hinges-slider-list');
    if (!list) return;
    list.innerHTML = '';

    const faceById = new Map();
    for (const f of model.faces) faceById.set(f.id, f);

    for (const h of model.hinges) {
      if (h.isOrphanBridge) continue;
      const child = faceById.get(h.childFaceId);
      const label = child ? child.label : `Bisagra #${h.id}`;
      const isSelected = state.selectedHinges?.has(h.id);

      const row = document.createElement('div');
      row.className = 'hinge-control-row' + (isSelected ? ' selected-hinge-row' : '');
      row.setAttribute('data-hinge-id', h.id);
      row.innerHTML = `
        <div class="hinge-row-header" style="cursor:pointer;" title="Haz clic para seleccionar/deseleccionar esta bisagra">
          <input type="checkbox" class="hinge-select-chk" ${isSelected ? 'checked' : ''} style="cursor:pointer;margin-right:6px;" />
          <span class="hinge-label" title="${label}" style="flex:1;">${label}</span>
          <span class="hinge-len">${h.length.toFixed(1)} mm</span>
          <div class="num-input-wrap" title="Escribe el ángulo (-180° a 180°)">
            <input type="number" id="hinge-num-${h.id}" min="-180" max="180" step="1" value="${Math.round(state.hingeAngles[h.id] || 0)}" class="cad-num-input hinge-num" />
            <span class="num-unit">°</span>
          </div>
        </div>
        <input type="range" id="hinge-slider-${h.id}" min="-180" max="180" step="1" value="${Math.round(state.hingeAngles[h.id] || 0)}" class="cad-slider hinge-slider" />
      `;

      const slider = row.querySelector(`#hinge-slider-${h.id}`);
      const numInput = row.querySelector(`#hinge-num-${h.id}`);
      const chk = row.querySelector('.hinge-select-chk');

      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        if (chk.checked) state.selectedHinges.add(h.id);
        else state.selectedHinges.delete(h.id);
        updateHingeSelectionUI();
        render2FDieline();
      });

      row.querySelector('.hinge-row-header').addEventListener('click', (e) => {
        if (e.target === chk || e.target === numInput) return;
        if (state.selectedHinges.has(h.id)) state.selectedHinges.delete(h.id);
        else state.selectedHinges.add(h.id);
        updateHingeSelectionUI();
        render2FDieline();
      });

      bindSliderAndNumeric(slider, numInput, -180, 180, 1, 0, (val) => {
        state.isPlaying = false;
        updatePlayButtonUI();
        state.hingeAngles[h.id] = val;
        state.customHingeTargetAngles[h.id] = val;
        applyFoldAngles();
      });

      row.addEventListener('mouseenter', () => {
        if (child) {
          state.hoveredFaceId = child.id;
          updateSelectionHighlight();
          render2FDieline();
        }
      });

      list.appendChild(row);
    }
    updateHingeSelectionUI();
  }

  function syncHingeSlidersFromAngles() {
    if (!state.dieline?.hinges) return;
    for (const h of state.dieline.hinges) {
      const angle = Math.round(state.hingeAngles[h.id] || 0);
      const s = document.getElementById(`hinge-slider-${h.id}`);
      const n = document.getElementById(`hinge-num-${h.id}`);
      if (s) s.value = angle;
      if (n && document.activeElement !== n) n.value = angle;
    }
  }

  function updateHingeSelectionUI() {
    const count = state.selectedHinges ? state.selectedHinges.size : 0;
    const total = state.dieline?.hinges?.length || 0;
    const status = document.getElementById('selected-hinges-status');
    const label = document.getElementById('selected-hinges-label');
    const btnTool = document.getElementById('btn-select-hinges-tool');
    if (btnTool) btnTool.classList.toggle('active', !!state.hingeSelectionMode);

    if (status) {
      if (state.hingeSelectionMode) {
        status.innerHTML = `<span style="color:#0284c7;font-weight:600;">Modo selección activo:</span> Toca líneas rojas en el plano 2D o en el visor 3D para seleccionarlas (${count} de ${total}).`;
      } else if (count > 0) {
        status.innerHTML = `<strong>${count}</strong> hendido(s) seleccionado(s) de ${total}.`;
      } else {
        status.textContent = 'Pulsa «Seleccionar» y toca las líneas de hendido (rojas) en el plano 2D o en el visor 3D para elegirlas.';
      }
    }
    if (label) {
      label.textContent = count > 0 ? `Rotar seleccionados (${count})` : 'Rotar seleccionados';
    }

    const list = document.getElementById('hinges-slider-list');
    if (list && state.dieline?.hinges) {
      for (const h of state.dieline.hinges) {
        const isSel = state.selectedHinges.has(h.id);
        const row = list.querySelector(`.hinge-control-row[data-hinge-id="${h.id}"]`);
        if (row) {
          row.classList.toggle('selected-hinge-row', isSel);
          const chk = row.querySelector('.hinge-select-chk');
          if (chk) chk.checked = isSel;
        }
      }
    }

    if (count > 0) {
      const firstId = state.selectedHinges.values().next().value;
      const angle = Math.round(state.hingeAngles[firstId] || 0);
      const selSlider = document.getElementById('selected-hinges-slider');
      const selNum = document.getElementById('selected-hinges-num');
      if (selSlider) selSlider.value = angle;
      if (selNum && document.activeElement !== selNum) selNum.value = angle;
    }
  }

  function initHingeMoreControls() {
    const btnSelectAll = document.getElementById('btn-select-all-hinges');
    if (btnSelectAll) {
      btnSelectAll.onclick = () => {
        if (!state.dieline?.hinges) return;
        state.selectedHinges = new Set(state.dieline.hinges.map(h => h.id));
        updateHingeSelectionUI();
        updateSelectionHighlight();
        render2FDieline();
      };
    }

    const allSlider = document.getElementById('all-hinges-slider');
    const allNum = document.getElementById('all-hinges-num');
    if (allSlider && allNum) {
      bindSliderAndNumeric(allSlider, allNum, -180, 180, 1, 0, (val) => {
        if (!state.dieline?.hinges) return;
        state.isPlaying = false;
        updatePlayButtonUI();
        for (const h of state.dieline.hinges) {
          state.hingeAngles[h.id] = val;
          state.customHingeTargetAngles[h.id] = val;
        }
        syncFoldOrderToDieline(false);
        applyFoldAngles();
        syncHingeSlidersFromAngles();
        const selSlider = document.getElementById('selected-hinges-slider');
        const selNum = document.getElementById('selected-hinges-num');
        if (selSlider) selSlider.value = val;
        if (selNum && document.activeElement !== selNum) selNum.value = val;
      });
    }

    const btnSelectTool = document.getElementById('btn-select-hinges-tool');
    if (btnSelectTool) {
      btnSelectTool.onclick = () => {
        state.hingeSelectionMode = !state.hingeSelectionMode;
        if (state.hingeSelectionMode && state.activeFoldOrderStep) {
          state.activeFoldOrderStep = null;
          renderFoldOrderUI();
        }
        btnSelectTool.classList.toggle('active', state.hingeSelectionMode);
        updateHingeSelectionUI();
        updateSelectionHighlight();
      };
    }

    const btnClear = document.getElementById('btn-clear-selected-hinges');
    if (btnClear) {
      btnClear.onclick = () => {
        state.selectedHinges.clear();
        updateHingeSelectionUI();
        updateSelectionHighlight();
        render2FDieline();
      };
    }

    const selSlider = document.getElementById('selected-hinges-slider');
    const selNum = document.getElementById('selected-hinges-num');
    if (selSlider && selNum) {
      bindSliderAndNumeric(selSlider, selNum, -180, 180, 1, 0, (val) => {
        if (!state.dieline?.hinges || !state.selectedHinges.size) return;
        state.isPlaying = false;
        updatePlayButtonUI();
        for (const hId of state.selectedHinges) {
          state.hingeAngles[hId] = val;
          state.customHingeTargetAngles[hId] = val;
        }
        syncFoldOrderToDieline(false);
        applyFoldAngles();
        syncHingeSlidersFromAngles();
      });
    }
  }

  // ============================================================================
  // EXPORTACIÓN ADICIONAL (CAPTURA PNG Y MODELO 3D .OBJ EN ESCALA 1:1 MM)
  // ============================================================================
  function exportPNGSnapshot() {
    if (!renderer || !scene || !camera) return;
    renderer.render(scene, camera);
    renderer.domElement.toBlob(blob => {
      if (blob) saveExport(blob, `${state.fileName.replace(/\.[^.]+$/, '')}_3D_${state.caliper}mm.png`);
    }, 'image/png');
  }

  function exportOBJModel() {
    if (!dielineRootGroup) return;
    dielineRootGroup.updateMatrixWorld(true);

    let obj = `# Exportado por ArtiosCAD 3D Web Engine (Escala 1:1 en milimetros)\n`;
    obj += `# Archivo origen: ${state.fileName} | Cartón: ${state.boardId} (${state.caliper} mm)\n\n`;

    let vertexOffset = 1;
    const vTemp = new THREE.Vector3();

    for (const [fid, item] of faceMeshMap.entries()) {
      const mesh = item.mesh;
      const geo = mesh.geometry;
      const pos = geo.attributes.position;

      obj += `o Panel_${fid}_${item.face.role}\n`;
      for (let i = 0; i < pos.count; i++) {
        vTemp.fromBufferAttribute(pos, i);
        vTemp.applyMatrix4(mesh.matrixWorld);
        obj += `v ${vTemp.x.toFixed(4)} ${vTemp.y.toFixed(4)} ${vTemp.z.toFixed(4)}\n`;
      }

      for (let i = 0; i < pos.count; i += 3) {
        const a = vertexOffset + i;
        const b = vertexOffset + i + 1;
        const c = vertexOffset + i + 2;
        obj += `f ${a} ${b} ${c}\n`;
      }
      vertexOffset += pos.count;
      obj += `\n`;
    }

    const blob = new Blob([obj], { type: 'text/plain;charset=utf-8' });
    saveExport(blob, `${state.fileName.replace(/\.[^.]+$/, '')}_${state.caliper}mm.obj`);
  }

  // ============================================================================
  // BUCLE DE ANIMACIÓN Y RENDERIZADO
  // ============================================================================
  let lastTime = performance.now();

  function animateLoop(now) {
    requestAnimationFrame(animateLoop);

    const dt = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;

    if (state.isPlaying) {
      let nextFold = state.masterFold + state.playDirection * state.playSpeed * dt;
      if (nextFold >= 1.0) {
        nextFold = 1.0;
        state.isPlaying = false;
        updatePlayButtonUI();
      } else if (nextFold <= 0.0) {
        nextFold = 0.0;
        state.isPlaying = false;
        updatePlayButtonUI();
      }
      setMasterFold(nextFold);
    }

    const controlsChanged = controls ? Boolean(controls.update()) : false;
    if ((needs3DRender || state.isPlaying || controlsChanged) && renderer && scene && camera) {
      renderer.render(scene, camera);
      needs3DRender = false;
    }
  }
})();
