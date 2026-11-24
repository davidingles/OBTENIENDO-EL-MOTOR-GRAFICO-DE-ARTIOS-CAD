const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const catalog = require('../scripts/model-catalog');
const library = require('../library-models');
const engine = require('../dieline-engine');

test('un modelo añadido queda en archivos versionables y se integra en una copia limpia sin datos de usuario', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'model-catalog-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const source = path.join(root, 'source');
  const clean = path.join(root, 'clean');
  const geometry = engine.buildDielineModel(fs.readFileSync(path.join(__dirname, '../b1 caja americana.svg'), 'utf8'));
  const model = library.create('Caja compartida ñ', 'C3', geometry, 'caja.svg', 1800000000001);
  catalog.storeModel(source, model);
  catalog.storeModel(source, model); // Safe retry after interrupted UI response.
  fs.mkdirSync(path.join(clean, 'assets'), {recursive:true});
  fs.cpSync(path.join(source, 'assets/user-models'), path.join(clean, 'assets/user-models'), {recursive:true});
  catalog.generate(clean);
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(clean, 'assets/user-models.js'), 'utf8'), context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.BUNDLED_USER_MODELS)), library.normalize([model]));
  assert.throws(() => catalog.storeModel(source, {...model, name:'Conflicto'}), /otra versión/);
  assert.deepEqual(catalog.readModels(path.join(source, 'assets/user-models'))[0].geometry, geometry);
  assert.throws(() => catalog.storeModel(source, {...model, num:'../../escape'}), /Identificador/);
  fs.writeFileSync(path.join(clean, 'assets/user-models/broken.json'), '{');
  assert.throws(() => catalog.generate(clean));
});
