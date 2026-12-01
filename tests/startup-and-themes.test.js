const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const engine = require('../dieline-engine');
const UserLibrary = require('../library-models');
const VectorCAD = require('../vector-cad');

const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');

function createMockElement(id) {
  const listeners = new Map();
  const attrs = new Map();
  return {
    id,
    value: '',
    textContent: '',
    title: '',
    hidden: false,
    disabled: false,
    open: false,
    style: {},
    dataset: {},
    classList: {
      classes: new Set(),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this.classes.has(c)) this.classes.delete(c); else this.classes.add(c);
        } else if (force) this.classes.add(c);
        else this.classes.delete(c);
        return this.classes.has(c);
      },
      contains(c) { return this.classes.has(c); }
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    showModal() { this.open = true; },
    show() { this.open = true; },
    close() { this.open = false; },
    focus() {},
    select() {},
    replaceChildren() {},
    append() {},
    appendChild() {},
    click() { this.trigger('click'); },
    closest: () => null,
    querySelector: () => null,
    innerHTML: '',
    options: [],
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    trigger(type, event = {}) {
      for (const fn of (listeners.get(type) || [])) fn(event);
    }
  };
}

function setupApp() {
  const els = new Map();
  const storage = new Map();
  const docElAttrs = new Map();
  const el = id => {
    if (!els.has(id)) els.set(id, createMockElement(id));
    return els.get(id);
  };

  global.window = global;
  require('../artios-assets.js');
  require('../assets/user-models.js');

  const sceneBg = { value: 0xf1f3f6, set(v) { this.value = v; } };
  const partCards = ['standard', 'copy_lid', 'auto_bottom'].map(key => {
    const c = createMockElement(`card-${key}`);
    c.setAttribute('data-part-key', key);
    return c;
  });

  const ctx = {
    DielineEngine: engine,
    UserLibrary,
    VectorCAD,
    TextEncoder,
    console,
    performance,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => {},
    window: {
      ARTIOS_DEFAULT_SVG: global.ARTIOS_DEFAULT_SVG,
      BUNDLED_USER_MODELS: global.BUNDLED_USER_MODELS,
      location: { protocol: 'file:' },
      addEventListener() {},
      localStorage: {
        getItem: k => storage.has(k) ? storage.get(k) : null,
        setItem: (k, v) => storage.set(k, String(v))
      }
    },
    document: {
      documentElement: {
        setAttribute: (k, v) => docElAttrs.set(k, String(v)),
        getAttribute: k => docElAttrs.has(k) ? docElAttrs.get(k) : null,
        removeAttribute: k => docElAttrs.delete(k)
      },
      body: { classList: createMockElement('body').classList },
      getElementById: el,
      createElement: tag => createMockElement(tag),
      querySelector: () => null,
      querySelectorAll: sel => sel === '.part-card' ? partCards : [],
      activeElement: null
    },
    alert: e => { throw Error(e); }
  };

  vm.createContext(ctx);
  const source = fs.readFileSync(require.resolve('../app.js'), 'utf8')
    .replace(/\}\)\(\);\s*$/, `
      scene = { background: { value: 0xf1f3f6, set(v) { this.value = v; } } };
      rebuild3DMesh = () => {};
      setMasterFold = () => {};
      let fitCameraCalls = 0;
      fitCameraToModel = () => { fitCameraCalls++; };
      buildHingeSlidersUI = () => {};
      render2FDieline = () => {};
      userLibraryModels = UserLibrary.normalize(window.BUNDLED_USER_MODELS || []);
      userLibraryReady = Promise.resolve();
      globalThis.api = {
        state,
        scene,
        getFitCameraCalls: () => fitCameraCalls,
        isDarkTheme,
        applyAppTheme,
        updateEmptyCanvasStartUI,
        resetAppToInitialState,
        loadFefcoModel,
        startNewB1Box,
        applyNewB1DimensionsFromModal,
        getMyModelsForModal,
        openMyModelsModal,
        initStartupAndThemeUI,
        initUIControls,
        setModalFilters(board, q) { myModelsModalBoardFilter = board; myModelsModalSearch = q; }
      };
    })();`);

  vm.runInContext(source, ctx);
  return { api: ctx.api, el, storage, docElAttrs, partCards };
}

test('index.html incluye botones de inicio, modales accesibles y botones de tema a la derecha de enviar al plotter', () => {
  const plotterIdx = html.indexOf('id="btn-send-plotter"');
  const darkIdx = html.indexOf('id="btn-theme-dark"');
  const cimpackIdx = html.indexOf('id="btn-theme-cimpack"');
  assert.ok(plotterIdx > 0, 'Debe existir el botón enviar al plotter');
  assert.ok(darkIdx > plotterIdx, 'El icono de modo oscuro debe ir a la derecha de enviar al plotter');
  assert.ok(cimpackIdx > darkIdx, 'El botón theme Cimpack debe ir a la derecha del icono de modo oscuro');
  assert.match(html, /id="btn-theme-cimpack"[^>]*>theme Cimpack</);

  assert.equal(html.includes('id="empty-canvas-start"'), false, 'No debe existir tarjeta/modal central sobre el canvas vacío');
  const rotateIdx = html.indexOf('id="btn-rotate-dieline"');
  const b1Idx = html.indexOf('id="btn-start-new-b1"');
  const newDieIdx = html.indexOf('id="btn-start-new-dieline"');
  assert.ok(rotateIdx > 0 && b1Idx > rotateIdx && newDieIdx > b1Idx, 'NUEVA CAJA B1 y Nuevo Troquel deben ir debajo de Girar troquel 90°');
  assert.match(html, /id="btn-start-new-b1"[\s\S]*?NUEVA CAJA B1/);
  assert.match(html, /id="btn-start-new-dieline"[\s\S]*?Nuevo Troquel/);

  assert.match(html, /id="vector-controls" class="vector-dock-bar">/, 'La barra de herramientas de vectores debe estar siempre visible (sin atributo hidden)');
  assert.equal(html.includes('id="vector-toggle"'), false, 'El botón Editar vectores ya no debe existir al estar la barra siempre visible');
  assert.ok(html.indexOf('id="vector-editor"') < html.indexOf('class="canvas-2d-stage"'), 'La barra de vectores debe ir arriba del área del canvas');

  assert.match(html, /id="new-b1-dialog"[^>]*aria-labelledby="new-b1-title"/);
  assert.match(html, /for="new-b1-length"/);
  assert.match(html, /for="new-b1-width"/);
  assert.match(html, /for="new-b1-height"/);

  assert.match(html, /id="my-models-modal"[^>]*aria-labelledby="my-models-modal-title"/);
  assert.match(html, /id="my-models-modal-grid"/);
});

test('al iniciar la app el canvas comienza vacío', () => {
  const { api } = setupApp();
  assert.equal(api.state.dieline, null);
});

test('NUEVA CAJA B1 carga la caja B1, abre la modal accesible y aplica largo, ancho y alto', async () => {
  const { api, el } = setupApp();
  await api.startNewB1Box();

  assert.ok(api.state.dieline, 'Debe cargar un troquel en el canvas');
  assert.equal(engine.detectB1AmericanBox(api.state.dieline).isB1, true, 'El modelo cargado debe ser una caja B1');
  assert.match(String(api.state.fileName || ''), /b1/i, 'La caja B1 inicial debe conservar el nombre del modelo incluido');
  assert.equal(Number(api.state.dieline.b1RetranqueoMm || 0), 0, 'No debe tener retranqueo aplicado al inicio');
  const baseFace = api.state.dieline.faces.find(f => f.id === api.state.dieline.dimensionBaseFaceId);
  assert.equal(baseFace?.label, 'Cara Cuerpo 3', 'La base por defecto de Nueva Caja B1 debe ser Cara Cuerpo 3');
  const supportFace = api.state.dieline.faces.find(f => f.id === api.state.dieline.rootFaceId);
  assert.equal(supportFace?.label, 'Solapa Inf. 3 (Int.)', 'El apoyo por defecto de cajas B1 debe ser Solapa Inf. 3 (Int.)');
  assert.equal(el('header-active-model-name').textContent.length > 0, true, 'El nombre del modelo debe mostrarse en la cabecera');
  assert.equal(el('header-active-model-modified').classList.contains('hidden'), true, 'Antes de modificar no debe mostrar modificado');
  assert.equal(el('new-b1-dialog').open, true, 'Debe abrirse la modal accesible de medidas');

  el('new-b1-length').value = '400';
  el('new-b1-width').value = '250';
  el('new-b1-height').value = '180';
  const fitBefore = api.getFitCameraCalls();
  const ok = api.applyNewB1DimensionsFromModal(true);

  assert.equal(ok, true);
  assert.ok(api.getFitCameraCalls() > fitBefore, 'Al cambiar medidas de la caja B1 debe reencuadrarse la cámara 3D para que no rebase el canvas');
  assert.equal(el('header-active-model-modified').classList.contains('hidden'), false, 'Al modificar medidas debe aparecer el indicador modificado en la cabecera');
  assert.equal(el('new-b1-dialog').open, false, 'La modal debe cerrarse tras aplicar medidas');
  assert.equal(api.state.paramL, 400);
  assert.equal(api.state.paramW, 250);
  assert.equal(api.state.paramH, 180);
  assert.equal(el('input-length').value, '400');
  assert.equal(el('input-width').value, '250');
  assert.equal(el('input-height').value, '180');

  const topFlaps = api.state.dieline.faces.filter(f => f.label.startsWith('Solapa Sup.'));
  const botFlaps = api.state.dieline.faces.filter(f => f.label.startsWith('Solapa Inf.'));
  assert.equal(topFlaps.length, 4);
  assert.equal(botFlaps.length, 4);
  for (const tf of topFlaps) {
    assert.ok(Math.abs(tf.bounds.height - botFlaps[0].bounds.height) < 0.5,
      `La solapa superior ${tf.label} (${tf.bounds.height.toFixed(2)} mm) debe coincidir con la inferior (${botFlaps[0].bounds.height.toFixed(2)} mm)`);
    assert.ok(tf.bounds.height > 100, `La solapa superior ${tf.label} no debe quedar aplastada (${tf.bounds.height.toFixed(2)} mm)`);
  }
});

test('Nuevo Troquel lista los modelos de Biblioteca - Mis modelos y filtra por cartón y búsqueda', () => {
  const { api } = setupApp();
  api.setModalFilters('ALL', '');
  const all = api.getMyModelsForModal();
  assert.ok(all.length >= 3, 'Debe listar todos los modelos guardados en Mis modelos');

  api.setModalFilters('C3', '');
  const onlyC3 = api.getMyModelsForModal();
  assert.ok(onlyC3.length >= 1 && onlyC3.every(m => m.boardCode === 'C3'));

  api.setModalFilters('ALL', 'americana');
  const searchB1 = api.getMyModelsForModal();
  assert.ok(searchB1.length >= 1 && searchB1.every(m => /americana/i.test(m.name)));
});

test('el modo oscuro cambia data-theme, persiste en localStorage y actualiza el fondo 3D', () => {
  const { api, el, storage, docElAttrs } = setupApp();
  api.initStartupAndThemeUI();
  assert.equal(api.isDarkTheme(), false);

  el('btn-theme-dark').trigger('click');
  assert.equal(api.isDarkTheme(), true);
  assert.equal(docElAttrs.get('data-theme'), 'dark');
  assert.equal(storage.get('troqueles-vicente-theme-v1'), 'dark');
  assert.equal(el('btn-theme-dark').getAttribute('aria-pressed'), 'true');
  assert.equal(api.scene.background.value, 0x0d131d);

  el('btn-theme-dark').trigger('click');
  assert.equal(api.isDarkTheme(), false);
  assert.equal(docElAttrs.has('data-theme'), false);
  assert.equal(storage.get('troqueles-vicente-theme-v1'), 'light');
  assert.equal(api.scene.background.value, 0xf1f3f6);
});

test('el botón redondo verde Reset está abajo a la izquierda del canvas y reinicia la app al estado inicial', async () => {
  assert.match(html, /id="btn-app-reset"[^>]*class="btn-canvas-reset"[^>]*>Reset</);
  const { api, el } = setupApp();
  await api.startNewB1Box();
  assert.ok(api.state.dieline, 'Debe haber un troquel cargado antes de pulsar Reset');

  api.resetAppToInitialState();
  assert.equal(api.state.dieline?.isNewBlankFile, true, 'Tras Reset el canvas debe iniciar archivo-nuevo listo para dibujar');
  assert.equal(api.state.dieline.cutSegments.length, 0);
  assert.equal(api.state.dieline.foldSegments.length, 0);
  assert.equal(api.state.baseDieline, null);
  assert.equal(api.state.fileName, 'archivo-nuevo');
  assert.equal(el('header-active-model-name').textContent, 'archivo-nuevo');
  assert.equal(el('param-sync-status').textContent, 'Sin troquel cargado');
  assert.equal(el('new-b1-dialog').open, false, 'Las modales abiertas deben cerrarse al pulsar Reset');
});

test('Fondo automático existe en PIEZAS y genera pliegues oblicuos a 45° y pestañas de fondo sobre una caja B1', () => {
  assert.match(html, /data-part-key="auto_bottom"[\s\S]*?Fondo automático/);
  global.window = global;
  require('../assets/user-models.js');
  const um = global.BUNDLED_USER_MODELS.find(m => engine.detectB1AmericanBox(m.geometry).isB1 && !m.geometry.b1RetranqueoMm);
  assert.ok(um, 'El catálogo debe incluir una caja B1 sin retranqueos');
  const resized = engine.resizeDielineParametric(um.geometry, 300, 200, 250);
  const withAutoBottom = engine.applyPartVariationToModel(resized, 'auto_bottom', {});
  assert.ok(!withAutoBottom.partError, withAutoBottom.partError);
  assert.equal(withAutoBottom.activePartVariation, 'auto_bottom');
  const tabs = withAutoBottom.faces.filter(f => /^Pestaña Fondo Auto\./.test(f.label));
  assert.equal(tabs.length, 2, 'Debe generar las 2 pestañas oblicuas de pegado del fondo automático');
  const obliqueHinges = withAutoBottom.hinges.filter(h => Number.isFinite(h.preservedPlanarSlope) && Math.abs(Math.abs(h.preservedPlanarSlope) - 1) < 0.05);
  assert.equal(obliqueHinges.length, 2, 'Debe crear las 2 bisagras oblicuas a 45°');
});

test('Conmutar en la interfaz de Copiar tapa a Fondo automático reemplaza limpiamente la base', async () => {
  global.window = global;
  require('../assets/pacdora-catalog/folding-box-dielines-p1.js');
  const { api, partCards } = setupApp();
  api.initUIControls();
  const entry = global.PACDORA_CATALOG_SHARDS['folding-box-dielines-p1'].find(x => String(x.num) === '10501002');
  const geom = engine.buildDielineModelFromPacdora(entry.knifeData, entry);
  await api.loadFefcoModel({ bundledModel: true, name: 'Caja #10501002', boardCode: 'C1', geometry: geom }, true);

  const copyCard = partCards.find(c => c.getAttribute('data-part-key') === 'copy_lid');
  const autoCard = partCards.find(c => c.getAttribute('data-part-key') === 'auto_bottom');
  assert.ok(copyCard && autoCard, 'Deben existir las tarjetas Copiar tapa y Fondo automático');

  // 1. Clic en Copiar tapa
  copyCard.click();
  assert.equal(api.state.dieline.activePartVariation, 'copy_lid');
  assert.ok(!api.state.dieline.partError, api.state.dieline.partError);
  assert.ok(api.state.dieline.faces.some(f => f.pacdoraName === 'HB2'));

  // 2. Sin ni siquiera cerrar el diálogo, clic directo en Fondo automático
  autoCard.click();
  assert.equal(api.state.dieline.activePartVariation, 'auto_bottom');
  assert.ok(!api.state.dieline.partError, api.state.dieline.partError);
  assert.ok(!api.state.dieline.faces.some(f => f.pacdoraName === 'HB2'), 'Debe eliminar la tapa copiada previa');
  assert.equal(
    api.state.dieline.faces.filter(f => /^Pestaña Fondo Auto\./.test(f.label)).length,
    2,
    'Debe acoplar las 2 pestañas oblicuas a 45° del fondo automático'
  );
});

test('al abrir un troquel por primera vez desde el canvas vacío su nombre aparece en la cabecera al primer clic', async () => {
  const { api, el } = setupApp();
  assert.equal(api.state.dieline, null);
  const firstModel = global.BUNDLED_USER_MODELS[0];
  await api.loadFefcoModel(firstModel, true);
  assert.equal(el('header-active-model').classList.contains('hidden'), false, 'El contenedor del nombre en cabecera debe ser visible al primer clic');
  assert.equal(el('header-active-model-name').textContent, firstModel.name, 'Debe mostrar el nombre del modelo al primer clic');
  assert.equal(el('header-active-model-modified').classList.contains('hidden'), true, 'No debe mostrar modificado recién abierto');
});
