const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const VectorCAD = require('../vector-cad.js');
const DielineEngine = require('../dieline-engine.js');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');

function blankModel() {
  const b = { minX: -250, maxX: 250, minY: -200, maxY: 200, width: 500, height: 400 };
  return {
    isNewBlankFile: true,
    cutSegments: [],
    cutSegmentsMm: [],
    foldSegments: [],
    foldSegmentsMm: [],
    guides: [],
    faces: [],
    hinges: [],
    bounds: { ...b },
    viewportBounds: { ...b }
  };
}

test('HTML incluye herramientas Rectángulo y Guía, modal horizontal inferior y diálogo de cambios sin guardar', () => {
  assert.match(html, /id="vector-tool-rect"[^>]*>.*Rectángulo/);
  assert.match(html, /id="vector-tool-guide"[^>]*>.*Guía/);
  assert.match(html, /id="vector-modal-rect-fields"/);
  assert.match(html, /id="vector-modal-guide-fields"/);
  assert.match(html, /id="vector-guide-angle"/);
  assert.doesNotMatch(html, /id="vector-btn-add-guide"/);
  assert.match(html, /id="vector-line-len"[\s\S]*?id="vector-line-angle"/);
  assert.match(html, /id="vector-tool-move"[^>]*title="[^"]*Atajo: G[^"]*"[^>]*>.*Mover/);
  assert.match(html, /id="vector-modal-move-fields"/);
  assert.match(html, /id="vector-move-dist"/);
  assert.match(html, /id="vector-move-copy-repeat"/);
  assert.match(html, /id="vector-tool-smart-trim"[^>]*title="[^"]*Atajo: T[^"]*"[^>]*>.*Trim/);
  assert.doesNotMatch(html, /id="vector-tool-cut-span"/);
  assert.match(html, /id="canvas-stroke-palette"/);
  assert.match(html, /class="canvas-color-dot active"[^>]*data-palette-color="#009ee3"/);
  assert.match(html, /id="vector-modal-select-fields"/);
  assert.match(html, /id="vector-select-same-color"[\s\S]*?Mismo color de trazo/);
  assert.match(html, /id="vector-btn-mirror-v"/);
  assert.match(html, /id="vector-btn-mirror-h"/);
  assert.match(html, /id="vector-tool-erase"[^>]*title="[^"]*Atajo: B[^"]*"[^>]*>.*Borrar/);
  assert.match(html, /id="vector-tool-pen"[^>]*>.*Pluma/);
  assert.match(html, /id="vector-tool-fill"[^>]*>.*Fill/);
  assert.match(html, /id="vector-modal-pen-fields"/);
  assert.match(html, /id="vector-modal-fill-fields"/);
  assert.match(html, /id="vector-fill-color"/);
  assert.match(html, /id="vector-tool-guide"[\s\S]*?id="vector-tool-parallel"[^>]*>.*Paralelo/);
  assert.match(html, /id="vector-modal-parallel-fields"/);
  assert.match(html, /id="vector-parallel-dist"/);
  assert.match(html, /id="vector-parallel-repeat"[\s\S]*?Repetir distancia/);
  assert.match(html, /id="vector-modal-esc"[^>]*>Esc</);
  assert.match(html, /id="vector-tool-stroke"[^>]*>.*Trazo/);
  assert.match(html, /id="vector-tool-mirror"[^>]*>.*Espejo/);
  assert.match(html, /id="vector-tool-group"[^>]*>.*Grupo/);
  assert.match(html, /id="vector-modal-stroke-fields"/);
  assert.match(html, /id="vector-modal-mirror-fields"/);
  assert.match(html, /id="vector-modal-group-fields"/);
  assert.match(css, /#vector-controls\.vector-dock-bar\s+\.vector-tools\s*\{[\s\S]*grid-template-columns:\s*repeat\(12,\s*auto\);/);
  assert.match(html, /id="btn-vicente-mode"[^>]*>Modo ZEN</);
  assert.match(css, /\.btn-canvas-vicente\s*\{[\s\S]*bottom:\s*18px;[\s\S]*right:\s*18px;/);
  assert.match(css, /body\.vicente-focus-mode\s+#drawer-panel,\s*body\.vicente-focus-mode\s+\.right-floating-container\s*\{[\s\S]*display:\s*none\s*!important;/);
  assert.match(html, /id="unsaved-changes-dialog"/);

  // El modal debe estar dentro de canvas-2d-stage (parte inferior del canvas)
  const stageIdx = html.indexOf('class="canvas-2d-stage"');
  const modalIdx = html.indexOf('id="vector-tool-modal"');
  assert.ok(stageIdx > 0 && modalIdx > stageIdx, 'vector-tool-modal debe ubicarse dentro de canvas-2d-stage');

  // Los campos de círculo, asa y rectángulo deben venir vacíos por defecto para permitir dibujo manual
  assert.doesNotMatch(html, /id="vector-circle-radius"[^>]*value="/);
  assert.doesNotMatch(html, /id="vector-handle-width"[^>]*value="/);
  assert.doesNotMatch(html, /id="vector-rect-width"[^>]*value="/);

  // CSS posiciona el modal abajo y en horizontal (flex-direction: row)
  assert.match(css, /\.canvas-2d-stage\s+\.vector-tool-modal\s*\{[\s\S]*bottom:\s*14px;[\s\S]*flex-direction:\s*row;/);
});

test('VectorCAD.rectangle crea un rectángulo cerrado de 4 segmentos y genera una cara válida al reconstruir', () => {
  const m0 = blankModel();
  const m1 = VectorCAD.rectangle(m0, { x: 10, y: 20 }, { x: 110, y: 80 }, 'cut');
  assert.equal(m1.cutSegments.length, 4);
  const rebuilt = VectorCAD.rebuild(m1, DielineEngine);
  assert.equal(rebuilt.faces.length, 1);
  assert.ok(Math.abs(rebuilt.bounds.width - 100) < 0.01);
  assert.ok(Math.abs(rebuilt.bounds.height - 60) < 0.01);
  assert.equal(rebuilt.isNewBlankFile, true);
  assert.deepEqual(rebuilt.viewportBounds, m0.viewportBounds);
});

test('VectorCAD guías infinitas: añadir, detectar, imantar a guías e intersecciones y borrar', () => {
  let m = blankModel();
  m = VectorCAD.addGuide(m, 'h', 50);
  m = VectorCAD.addGuide(m, 'v', 120);
  assert.equal(m.guides.length, 2);

  // Imán a intersección de guías (120, 50)
  const snapInter = VectorCAD.snap(m, { x: 121.5, y: 48.8 }, 5);
  assert.equal(snapInter.snapped, true);
  assert.equal(snapInter.snapType, 'endpoint');
  assert.equal(snapInter.x, 120);
  assert.equal(snapInter.y, 50);

  // Imán a línea guía horizontal sola
  const snapH = VectorCAD.snap(m, { x: 10, y: 52 }, 5);
  assert.equal(snapH.snapped, true);
  assert.equal(snapH.y, 50);

  // Hit test y borrado individual
  const hit = VectorCAD.hitGuide(m, { x: 0, y: 51 }, 5);
  assert.ok(hit && hit.type === 'guide' && hit.guide.orientation === 'h');
  m = VectorCAD.deleteGuide(m, hit.id);
  assert.equal(m.guides.length, 1);
  assert.equal(m.guides[0].orientation, 'v');

  // Limpiar todas las guías
  m = VectorCAD.clearGuides(m);
  assert.equal(m.guides.length, 0);
});

test('VectorCAD.rebuild permite vaciar todos los trazos en archivo-nuevo sin error', () => {
  const m0 = blankModel();
  const rebuilt = VectorCAD.rebuild(m0, DielineEngine);
  assert.equal(rebuilt.cutSegments.length, 0);
  assert.equal(rebuilt.isNewBlankFile, true);
  assert.deepEqual(rebuilt.bounds, m0.viewportBounds);
});

test('VectorCAD guías con ángulo: añadir, detectar e imantar a guía inclinada e intersección', () => {
  let m = blankModel();
  m = VectorCAD.addGuide(m, 'a', { x: 0, y: 0 }, 45);
  m = VectorCAD.addGuide(m, 'h', -100);
  assert.equal(m.guides.length, 2);
  assert.equal(m.guides[0].orientation, 'a');
  assert.equal(m.guides[0].angleDeg, 45);

  // En coordenadas canvas (Y hacia abajo), 45° hacia arriba pasa por (100, -100)
  const hit = VectorCAD.hitGuide(m, { x: 100, y: -99 }, 5);
  assert.ok(hit && hit.type === 'guide');

  const snapInter = VectorCAD.snap(m, { x: 101.5, y: -99 }, 5);
  assert.equal(snapInter.snapped, true);
  assert.equal(snapInter.snapType, 'endpoint');
  assert.ok(Math.abs(snapInter.x - 100) < 0.01);
  assert.ok(Math.abs(snapInter.y - (-100)) < 0.01);
});

test('VectorCAD Paralelo: crea el mismo tipo de entidad (línea->línea, guía->guía, círculo->círculo)', () => {
  let m = blankModel();
  m = VectorCAD.addLine(m, { x: 0, y: 0 }, { x: 200, y: 0 }, 'cut');
  m = VectorCAD.addGuide(m, 'v', 50);
  m = VectorCAD.circle(m, { x: 300, y: 100 }, 30, 'cut');

  // 1. Paralelo a una línea -> crea otra línea paralela del mismo tipo
  const refLine = VectorCAD.findNearestReference(m, { x: 120, y: 10 });
  assert.equal(refLine.type, 'segment');
  const resLine = VectorCAD.addParallelEntity(m, refLine, { x: 120, y: 10 }, 25);
  assert.equal(resLine.entityType, 'segment');
  m = resLine.model;
  const addedSeg = m.cutSegments[m.cutSegments.length - 1];
  assert.ok(Math.abs(addedSeg.y1 - 25) < 0.01 && Math.abs(addedSeg.y2 - 25) < 0.01);

  // 2. Paralelo a una guía -> crea otra guía paralela
  const refGuide = VectorCAD.findNearestReference(m, { x: 42, y: 80 });
  assert.equal(refGuide.type, 'guide');
  const resGuide = VectorCAD.addParallelEntity(m, refGuide, { x: 42, y: 80 }, 15);
  assert.equal(resGuide.entityType, 'guide');
  m = resGuide.model;
  const addedGuide = m.guides[m.guides.length - 1];
  assert.equal(addedGuide.orientation, 'v');
  assert.equal(addedGuide.pos, 35);

  // 3. Paralelo a un círculo hacia fuera -> crea otro círculo concéntrico con R + d
  const refCircle = VectorCAD.findNearestReference(m, { x: 332, y: 100 });
  assert.equal(refCircle.type, 'circle');
  assert.ok(Math.abs(refCircle.radius - 30) < 0.1);
  const segCountBefore = m.cutSegments.length;
  const resCircle = VectorCAD.addParallelEntity(m, refCircle, { x: 345, y: 100 }, 10);
  assert.equal(resCircle.entityType, 'circle');
  m = resCircle.model;
  assert.ok(m.cutSegments.length > segCountBefore + 20);
  const outerRef = VectorCAD.findNearestReference(m, { x: 340, y: 100 });
  assert.equal(outerRef.type, 'circle');
  assert.ok(Math.abs(outerRef.radius - 40) < 0.1);
});

test('VectorCAD Pluma Bézier: crea curvas con manejadores, detecta manejadores editables y conserva rellenos Fill', () => {
  let m = blankModel();
  const res = VectorCAD.upsertBezierPath(m, {
    id: 'pen-test-1',
    kind: 'cut',
    closed: true,
    nodes: [
      { x: 0, y: 0, handleIn: { x: -20, y: 0 }, handleOut: { x: 20, y: -30 } },
      { x: 100, y: 0, handleIn: { x: 80, y: -30 }, handleOut: { x: 120, y: 20 } },
      { x: 50, y: 80, handleIn: { x: 80, y: 80 }, handleOut: { x: 20, y: 80 } }
    ]
  });
  m = res.model;
  assert.equal(m.bezierPaths.length, 1);
  assert.ok(m.cutSegments.length >= 48, 'La curva Bézier cerrada debe teselarse en segmentos de corte');

  // Detectar manejador para manipularlo
  const hitH = VectorCAD.hitBezierControl(m, { x: 21, y: -29 }, 5);
  assert.ok(hitH && hitH.pathId === 'pen-test-1' && hitH.nodeIndex === 0 && hitH.part === 'handleOut');

  // Reconstruir conserva bezierPaths, genera cara cerrada y conserva regionFills
  m.regionFills = [{ id: 'fill-1', polygon: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 80 }], color: '#38bdf8', opacity: 0.8 }];
  const rebuilt = VectorCAD.rebuild(m, DielineEngine);
  assert.equal(rebuilt.faces.length, 1);
  assert.equal(rebuilt.bezierPaths.length, 1);
  assert.equal(rebuilt.regionFills.length, 1);
});

test('VectorCAD Mover e imán a nodos Bézier: mueve líneas, guías y trazos Bézier con sus manejadores', () => {
  let m = blankModel();
  m = VectorCAD.addLine(m, { x: 0, y: 0 }, { x: 100, y: 0 }, 'cut');
  m = VectorCAD.addGuide(m, 'h', 40);
  m = VectorCAD.upsertBezierPath(m, {
    id: 'pen-move-1',
    kind: 'cut',
    closed: false,
    nodes: [
      { x: 200, y: 50, handleIn: null, handleOut: { x: 230, y: 20 } },
      { x: 280, y: 50, handleIn: { x: 250, y: 20 }, handleOut: null }
    ]
  }).model;

  // Imán a nodo ancla de Bézier
  const snapNode = VectorCAD.snap(m, { x: 202, y: 49 }, 8);
  assert.equal(snapNode.snapped, true);
  assert.equal(snapNode.snapType, 'endpoint');
  assert.equal(snapNode.x, 200);
  assert.equal(snapNode.y, 50);

  // Mover línea libremente (+30, +15)
  const refLine = VectorCAD.findNearestReference(m, { x: 50, y: 2 });
  m = VectorCAD.moveReference(m, refLine, 30, 15).model;
  assert.equal(m.cutSegments[0].x1, 30);
  assert.equal(m.cutSegments[0].y1, 15);

  // Mover guía horizontal (+0, +25) -> pos 65
  const refGuide = VectorCAD.findNearestReference(m, { x: 10, y: 41 });
  m = VectorCAD.moveReference(m, refGuide, 0, 25).model;
  assert.equal(m.guides[0].pos, 65);

  // Mover trazo Bézier (+10, -20) mueve tanto los segmentos como los nodos y manejadores
  const refPen = VectorCAD.findNearestReference(m, { x: 205, y: 45 });
  m = VectorCAD.moveReference(m, refPen, 10, -20).model;
  const bp = m.bezierPaths.find(p => p.id === 'pen-move-1');
  assert.equal(bp.nodes[0].x, 210);
  assert.equal(bp.nodes[0].y, 30);
  assert.equal(bp.nodes[0].handleOut.x, 240);
  assert.equal(bp.nodes[0].handleOut.y, 0);
});

test('VectorCAD copyReference copia sin borrar el original y eraseSegmentSpan (X) borra solo el tramo entre cruces', () => {
  let m = blankModel();
  // Línea horizontal de x=0 a x=300 en y=50
  m = VectorCAD.addLine(m, { x: 0, y: 50 }, { x: 300, y: 50 }, 'cut');
  // Dos líneas verticales que la cruzan en x=100 y x=200
  m = VectorCAD.addLine(m, { x: 100, y: 0 }, { x: 100, y: 100 }, 'cut');
  m = VectorCAD.addLine(m, { x: 200, y: 0 }, { x: 200, y: 100 }, 'cut');

  // 1. copyReference copia la línea horizontal desplazada +40 en Y conservando el original
  const ref = VectorCAD.findNearestReference(m, { x: 50, y: 51 });
  const copied = VectorCAD.copyReference(m, ref, 0, 40).model;
  assert.equal(copied.cutSegments.length, 4);
  assert.equal(copied.cutSegments[0].y1, 50);
  assert.equal(copied.cutSegments[3].y1, 90);

  // 2. eraseSegmentSpan (X) en el tramo central (x=150, y=50) borra SOLO [100..200] y conserva [0..100] y [200..300]
  const resMid = VectorCAD.eraseSegmentSpan(m, { x: 150, y: 50 });
  assert.equal(resMid.partial, true);
  const horiz = resMid.model.cutSegments.filter(s => Math.abs(s.y1 - 50) < 0.01 && Math.abs(s.y2 - 50) < 0.01);
  assert.equal(horiz.length, 2);
  const xs = horiz.map(s => [Math.min(s.x1, s.x2), Math.max(s.x1, s.x2)]).sort((a, b) => a[0] - b[0]);
  assert.ok(Math.abs(xs[0][0] - 0) < 0.01 && Math.abs(xs[0][1] - 100) < 0.01);
  assert.ok(Math.abs(xs[1][0] - 200) < 0.01 && Math.abs(xs[1][1] - 300) < 0.01);

  // 3. eraseSegmentSpan (X) en un vector sin cruces borra el vector completo
  let m2 = blankModel();
  m2 = VectorCAD.addLine(m2, { x: 0, y: 0 }, { x: 80, y: 0 }, 'cut');
  const resFull = VectorCAD.eraseSegmentSpan(m2, { x: 40, y: 1 });
  assert.equal(resFull.partial, false);
  assert.equal(resFull.model.cutSegments.length, 0);
});

test('VectorCAD selectConnectedChain selecciona todos los vectores unidos al primero y excluye los desconectados', () => {
  let m = blankModel();
  // Cadena conectada de 3 segmentos (L + continuación en fold)
  m = VectorCAD.addLine(m, { x: 0, y: 0 }, { x: 100, y: 0 }, 'cut');
  m = VectorCAD.addLine(m, { x: 100, y: 0 }, { x: 100, y: 80 }, 'cut');
  m = VectorCAD.addLine(m, { x: 100, y: 80 }, { x: 0, y: 80 }, 'fold');
  // Segmento desconectado aparte
  m = VectorCAD.addLine(m, { x: 300, y: 300 }, { x: 400, y: 300 }, 'cut');

  const chain = VectorCAD.selectConnectedChain(m, { kind: 'cut', index: 0 });
  assert.equal(chain.items.length, 3);
  assert.ok(chain.box && chain.box.minX === 0 && chain.box.maxX === 100 && chain.box.maxY === 80);
});

test('VectorCAD Espejo/Array, Grupo/Desagrupar y Trazo color funcionan correctamente', () => {
  let m = blankModel();
  m = VectorCAD.addLine(m, { x: 10, y: 0 }, { x: 30, y: 20 }, 'cut');
  m = VectorCAD.addLine(m, { x: 30, y: 20 }, { x: 10, y: 40 }, 'cut');
  m = VectorCAD.addGuide(m, 'v', 50);

  // 1. Agrupar y colorear todo el grupo con Trazo
  const grp = VectorCAD.groupSegments(m, [{ kind: 'cut', index: 0 }, { kind: 'cut', index: 1 }]);
  m = grp.model;
  assert.ok(m.cutSegments[0].vectorGroup && m.cutSegments[0].vectorGroup === m.cutSegments[1].vectorGroup);
  m = VectorCAD.setStrokeColor(m, { kind: 'cut', index: 0 }, '#facc15');
  assert.equal(m.cutSegments[0].strokeColor, '#facc15');
  assert.equal(m.cutSegments[1].strokeColor, '#facc15');

  // 2. Espejo con copia única respecto a la guía vertical x=50 (10 -> 90, 30 -> 70)
  const axis = VectorCAD.findNearestReference(m, { x: 50, y: 100 });
  const mirrored = VectorCAD.mirrorSegments(m, null, axis, { isCopy: true, copies: 1 });
  assert.equal(mirrored.cutSegments.length, 4);
  assert.ok(Math.abs(mirrored.cutSegments[2].x1 - 90) < 0.01 && Math.abs(mirrored.cutSegments[2].x2 - 70) < 0.01);

  // 3. Array en espejo con 3 copias -> 2 originales + 3*2 copias = 8 segmentos
  const arrayMirrored = VectorCAD.mirrorSegments(m, null, axis, { isCopy: true, copies: 3 });
  assert.equal(arrayMirrored.cutSegments.length, 8);

  // 4. Desagrupar quita vectorGroup
  const ungrp = VectorCAD.ungroupSegments(m, [{ kind: 'cut', index: 0 }]);
  assert.equal(ungrp.model.cutSegments[0].vectorGroup, undefined);
  assert.equal(ungrp.model.cutSegments[1].vectorGroup, undefined);

  // 5. Extender (F) prolonga solo el extremo más cercano al cursor sin reducir un cruce existente
  let mExt = blankModel();
  mExt = VectorCAD.addLine(mExt, { x: 0, y: 50 }, { x: 120, y: 50 }, 'cut'); // cruza x=50, libre por la derecha hasta x=200
  mExt = VectorCAD.addLine(mExt, { x: 50, y: 0 }, { x: 50, y: 100 }, 'cut');
  mExt = VectorCAD.addLine(mExt, { x: 200, y: 0 }, { x: 200, y: 100 }, 'cut');
  const extended = VectorCAD.collide(mExt, { kind: 'cut', index: 0 }, { x: 115, y: 50 }, true);
  assert.equal(extended.cutSegments[0].x1, 0, 'El extremo izquierdo no debe reducirse ni alterarse');
  assert.equal(extended.cutSegments[0].x2, 200, 'El extremo derecho debe prolongarse hasta x=200');
});

test('VectorCAD selectShortestConnectedPath selecciona todos los vectores concatenados desde el primero hasta el último', () => {
  let m = blankModel();
  // Cadena de 4 segmentos concatenados: 0 -> 1 -> 2 -> 3
  m = VectorCAD.addLine(m, { x: 0, y: 0 }, { x: 50, y: 0 }, 'cut');     // 0
  m = VectorCAD.addLine(m, { x: 50, y: 0 }, { x: 100, y: 0 }, 'cut');   // 1
  m = VectorCAD.addLine(m, { x: 100, y: 0 }, { x: 100, y: 50 }, 'cut'); // 2
  m = VectorCAD.addLine(m, { x: 100, y: 50 }, { x: 150, y: 50 }, 'cut');// 3

  // Seleccionar desde el 0 hasta el 2 debe devolver exactamente [0, 1, 2] y excluir el 3
  const res = VectorCAD.selectShortestConnectedPath(m, { kind: 'cut', index: 0 }, { kind: 'cut', index: 2 });
  assert.equal(res.connected, true);
  assert.equal(res.items.length, 3);
  assert.deepEqual(res.items.map(it => it.index), [0, 1, 2]);
});

test('VectorCAD intersectLines (herramienta Intersección, tecla I) prolonga dos trazos abiertos hasta encontrarse', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="vector-tool-intersect"/);

  // Caso 1: línea vertical abierta abajo-izquierda y diagonal abierta arriba-derecha (como en la captura)
  let m = blankModel();
  m = VectorCAD.addLine(m, { x: 0, y: 0 }, { x: 0, y: 30 }, 'cut');       // vertical en x=0
  m = VectorCAD.addLine(m, { x: 40, y: 90 }, { x: 80, y: 130 }, 'cut');   // diagonal y = x + 50 -> cruza x=0 en (0, 50)

  const prev = VectorCAD.intersectPreview(m, { kind: 'cut', index: 0 }, { kind: 'cut', index: 1 });
  assert.ok(prev && Math.abs(prev.vertex.x - 0) < 0.01 && Math.abs(prev.vertex.y - 50) < 0.01);

  const joined = VectorCAD.intersectLines(m, { kind: 'cut', index: 0 }, { kind: 'cut', index: 1 });
  assert.ok(Math.abs(joined.cutSegments[0].x1 - 0) < 0.01 && Math.abs(joined.cutSegments[0].y1 - 0) < 0.01);
  assert.ok(Math.abs(joined.cutSegments[0].x2 - 0) < 0.01 && Math.abs(joined.cutSegments[0].y2 - 50) < 0.01);
  assert.ok(Math.abs(joined.cutSegments[1].x1 - 0) < 0.01 && Math.abs(joined.cutSegments[1].y1 - 50) < 0.01);
  assert.ok(Math.abs(joined.cutSegments[1].x2 - 80) < 0.01 && Math.abs(joined.cutSegments[1].y2 - 130) < 0.01);

  // Caso 2: corte + hendido también se prolongan hasta encontrarse
  let mMix = blankModel();
  mMix = VectorCAD.addLine(mMix, { x: 0, y: 0 }, { x: 40, y: 0 }, 'cut');
  mMix = VectorCAD.addLine(mMix, { x: 100, y: 30 }, { x: 100, y: 80 }, 'fold');
  const joinedMix = VectorCAD.intersectLines(mMix, { kind: 'cut', index: 0 }, { kind: 'fold', index: 0 });
  assert.ok(Math.abs(joinedMix.cutSegments[0].x2 - 100) < 0.01 && Math.abs(joinedMix.cutSegments[0].y2 - 0) < 0.01);
  assert.ok(Math.abs(joinedMix.foldSegments[0].x1 - 100) < 0.01 && Math.abs(joinedMix.foldSegments[0].y1 - 0) < 0.01);

  // Caso 3: líneas paralelas lanzan error claro
  let mPar = blankModel();
  mPar = VectorCAD.addLine(mPar, { x: 0, y: 0 }, { x: 50, y: 0 }, 'cut');
  mPar = VectorCAD.addLine(mPar, { x: 0, y: 20 }, { x: 50, y: 20 }, 'cut');
  assert.throws(() => VectorCAD.intersectLines(mPar, { kind: 'cut', index: 0 }, { kind: 'cut', index: 1 }), /paralelas/i);
});

test('3D plano sin deformación en paneles sin hendido, reclasificación magenta/azul, base/cotas en archivo-nuevo e iconos SVG + atajo P', () => {
  // 1. Paneles divididos solo con cortes (sin hendidos): puentes huérfanos permanecen planos (defaultAngle = 0)
  let flat = blankModel();
  flat = VectorCAD.rectangle(flat, { x: 0, y: 0 }, { x: 300, y: 200 }, 'cut');
  flat = VectorCAD.addLine(flat, { x: 130, y: 0 }, { x: 130, y: 200 }, 'cut');
  flat = VectorCAD.addLine(flat, { x: 170, y: 0 }, { x: 170, y: 200 }, 'cut');
  flat = VectorCAD.rebuild(flat, DielineEngine);
  assert.equal(flat.faces.length, 3);
  for (const h of flat.hinges) {
    assert.equal(h.isOrphanBridge, true);
    assert.equal(h.defaultAngle, 0, 'Un puente huérfano sin hendido nunca debe plegar a 90°');
  }
  const rerootedFlat = DielineEngine.rerootDielineModel(flat, flat.faces[0].id, { keepDimensionBase: true });
  for (const h of rerootedFlat.hinges) {
    assert.equal(h.defaultAngle, 0);
  }

  // 2. Cambiar dos líneas de corte a magenta (#e5007d) las convierte en hendidos reales con bisagras verticales
  let folded = VectorCAD.setSegmentsColor(flat, [{ kind: 'cut', index: 4 }, { kind: 'cut', index: 5 }], '#e5007d');
  assert.equal(folded.foldSegments.length, 2);
  assert.equal(folded.cutSegments.length, 4);
  folded = VectorCAD.rebuild(folded, DielineEngine);
  assert.equal(folded.faces.length, 3);
  assert.equal(folded.hinges.length, 2);
  for (const h of folded.hinges) {
    assert.ok(!h.isOrphanBridge, 'Los trazos magenta son hendidos reales, no puentes huérfanos');
    assert.ok(Math.abs(h.p1.x - h.p2.x) < 0.01, 'Las bisagras deben seguir el eje vertical del hendido');
  }

  // 3. Elegir base en archivo-nuevo habilita hasExplicitBase y genera cotas (sizeArrowData)
  const withBase = DielineEngine.setDimensionBaseFace(folded, folded.faces[1].id);
  assert.equal(withBase.hasExplicitBase, true);
  assert.ok(Array.isArray(withBase.sizeArrowData) && withBase.sizeArrowData.length > 0);
  const rebuiltAfterBase = VectorCAD.rebuild(withBase, DielineEngine);
  assert.equal(rebuiltAfterBase.hasExplicitBase, true);
  assert.ok(rebuiltAfterBase.sizeArrowData.length > 0);

  // 4. HTML incluye iconos SVG a color (.vtool-ico) y atajo P para Paralelo
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /class="vtool-ico"/);
  assert.match(html, /id="vector-tool-parallel"[^>]*Atajo: P/);
  assert.match(html, /id="vector-mirror-angle"/);
});

test('VectorCAD Espejo: soporta eje horizontal y eje con ángulo personalizado en grados', () => {
  let m = blankModel();
  m = VectorCAD.addLine(m, { x: 10, y: 20 }, { x: 30, y: 20 }, 'cut');

  // 1. Eje horizontal y = 50 -> (10,20)-(30,20) reflejado a (10,80)-(30,80)
  const mirroredH = VectorCAD.mirrorSegments(m, null, { type: 'guide', p0: { x: 0, y: 50 }, v: { x: 1, y: 0 } }, { isCopy: true, copies: 1 });
  assert.equal(mirroredH.cutSegments.length, 2);
  assert.ok(Math.abs(mirroredH.cutSegments[1].x1 - 10) < 0.01 && Math.abs(mirroredH.cutSegments[1].y1 - 80) < 0.01);
  assert.ok(Math.abs(mirroredH.cutSegments[1].x2 - 30) < 0.01 && Math.abs(mirroredH.cutSegments[1].y2 - 80) < 0.01);

  // 2. Eje a -45° pasando por (0,0) (v = (cos(-45), -sin(-45)) = (√2/2, √2/2), recta y = x) -> (10,20) se refleja a (20,10)
  const rad = -45 * Math.PI / 180;
  const mirroredAng = VectorCAD.mirrorSegments(m, null, { type: 'guide', p0: { x: 0, y: 0 }, v: { x: Math.cos(rad), y: -Math.sin(rad) } }, { isCopy: true, copies: 1 });
  assert.equal(mirroredAng.cutSegments.length, 2);
  assert.ok(Math.abs(mirroredAng.cutSegments[1].x1 - 20) < 0.01 && Math.abs(mirroredAng.cutSegments[1].y1 - 10) < 0.01);
  assert.ok(Math.abs(mirroredAng.cutSegments[1].x2 - 20) < 0.01 && Math.abs(mirroredAng.cutSegments[1].y2 - 30) < 0.01);
});

test('VectorCAD Array circular (rotateArraySegments) y rueda del ratón en inputs numéricos', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="vector-tool-array"/);
  assert.match(html, /id="vector-modal-array-fields"/);
  assert.match(html, /id="vector-array-angle"/);
  assert.match(html, /id="vector-array-count"/);

  let m = blankModel();
  m = VectorCAD.addLine(m, { x: 100, y: 0 }, { x: 150, y: 0 }, 'cut');
  // 3 copias cada 90° alrededor de (0,0) -> (0,-100)-(0,-150), (-100,0)-(-150,0), (0,100)-(0,150)
  const arr = VectorCAD.rotateArraySegments(m, [{ kind: 'cut', index: 0 }], { x: 0, y: 0 }, 90, 3);
  assert.equal(arr.cutSegments.length, 4);
  // 1ª copia (+90° -> arriba en canvas Y hacia abajo): (0, -100) a (0, -150)
  assert.ok(Math.abs(arr.cutSegments[1].x1 - 0) < 0.01 && Math.abs(arr.cutSegments[1].y1 - (-100)) < 0.01);
  assert.ok(Math.abs(arr.cutSegments[1].x2 - 0) < 0.01 && Math.abs(arr.cutSegments[1].y2 - (-150)) < 0.01);
  // 2ª copia (+180°): (-100, 0) a (-150, 0)
  assert.ok(Math.abs(arr.cutSegments[2].x1 - (-100)) < 0.01 && Math.abs(arr.cutSegments[2].y1 - 0) < 0.01);
  // 3ª copia (+270°): (0, 100) a (0, 150)
  assert.ok(Math.abs(arr.cutSegments[3].x1 - 0) < 0.01 && Math.abs(arr.cutSegments[3].y1 - 100) < 0.01);

  // Rechaza ángulo 0°
  assert.throws(() => VectorCAD.rotateArraySegments(m, null, { x: 0, y: 0 }, 0, 2), /distinto de 0/i);

  // app.js incluye control global de rueda en inputs numéricos, rueda copias en Array, Ctrl 5° / Shift 1°, reglas CAD y optimizaciones 2D/3D
  const appJs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(appJs, /function initNumericInputWheelControls\(/);
  assert.match(appJs, /function getArrayAngleSnapStep\(/);
  assert.match(appJs, /function scheduleRender2D\(/);
  assert.match(appJs, /function mark3DDirty\(/);
  assert.match(appJs, /function drawCanvasRulers\(/);
  assert.match(appJs, /AUTOCAD_CROSSHAIR_CURSOR/);

  // Cotas debajo de Doblaje en el rail izquierdo, y accesos rápidos a la izquierda de los 6 colores
  assert.match(html, /data-drawer-tab="more"[\s\S]*?data-drawer-tab="cotas"[\s\S]*?<span>Cotas<\/span>/);
  assert.match(html, /id="drawer-tab-cotas"[\s\S]*?id="dimension-mode-switch"/);
  const quickIdx = html.indexOf('class="canvas-top-quick-actions"');
  const paletteIdx = html.indexOf('id="canvas-stroke-palette"');
  assert.ok(quickIdx > 0 && paletteIdx > quickIdx, 'Los botones rápidos deben ir a la izquierda de la paleta de 6 colores');
});

test('Rectángulo selecciona lados individuales (Shift+clic selecciona cadena unida) y G×2 / G×3 mueven extremo o prolongan', () => {
  // 1. Rectángulo sin vectorGroup automático: clic selecciona 1 solo lado; Shift+clic selecciona los 4 lados unidos
  let m = blankModel();
  m = VectorCAD.rectangle(m, { x: 0, y: 0 }, { x: 100, y: 100 }, 'cut');
  assert.equal(m.cutSegments.length, 4);
  for (const seg of m.cutSegments) {
    assert.equal(seg.vectorGroup, undefined, 'Cada lado del rectángulo debe ser seleccionable individualmente');
  }
  const singleSegs = VectorCAD.getReferenceSegments(m, { type: 'line', kind: 'cut', index: 1 });
  assert.equal(singleSegs.length, 1);

  const chain = VectorCAD.selectShortestConnectedPath(m, { kind: 'cut', index: 1 }, { kind: 'cut', index: 1 });
  assert.equal(chain.items.length, 4, 'Shift+clic sobre un lado unido debe seleccionar los 4 lados conectados');

  // 2. moveSegmentEndpoint (G×2 y G×3): mueve solo el extremo elegido y deja fijo el opuesto
  let ml = blankModel();
  ml = VectorCAD.addLine(ml, { x: 0, y: 0 }, { x: 30, y: 40 }, 'cut'); // longitud 50, dirección (0.6, 0.8)
  // G×2: mover extremo 'b' libremente a (60, 10) dejando 'a' en (0, 0)
  const movedEnd = VectorCAD.moveSegmentEndpoint(ml, { kind: 'cut', index: 0 }, 'b', { x: 60, y: 10 });
  assert.equal(movedEnd.model.cutSegments[0].x1, 0);
  assert.equal(movedEnd.model.cutSegments[0].y1, 0);
  assert.equal(movedEnd.model.cutSegments[0].x2, 60);
  assert.equal(movedEnd.model.cutSegments[0].y2, 10);

  // G×3: prolongar extremo 'b' +50 mm sobre la misma recta (0.6, 0.8) -> (60, 80) manteniendo ángulo exacto
  const extended = VectorCAD.moveSegmentEndpoint(ml, { kind: 'cut', index: 0 }, 'b', { x: 60, y: 80 });
  assert.equal(extended.model.cutSegments[0].x1, 0);
  assert.equal(extended.model.cutSegments[0].y1, 0);
  assert.equal(extended.model.cutSegments[0].x2, 60);
  assert.equal(extended.model.cutSegments[0].y2, 80);

  const appJs = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(appJs, /function cycleMoveMode\(/);
  assert.match(appJs, /function computeMoveEndpointTarget\(/);
});
