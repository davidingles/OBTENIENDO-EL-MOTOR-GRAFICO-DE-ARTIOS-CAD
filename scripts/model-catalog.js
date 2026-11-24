const fs = require('node:fs');
const path = require('node:path');
const library = require('../library-models');

function readModels(directory) {
  const models = [];
  for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.json')).sort()) {
    const filename = path.join(directory, name);
    if (fs.statSync(filename).size > 8000000) throw Error(`Modelo demasiado grande: ${name}`);
    const model = library.validate(JSON.parse(fs.readFileSync(filename, 'utf8')));
    if (name !== `${model.num}.json`) throw Error(`Identificador y archivo no coinciden: ${name}`);
    models.push(model);
  }
  return library.normalize(models);
}

function catalogScript(models) {
  return '// Generado desde assets/user-models/*.json. No editar a mano.\n' +
    '(function(root){root.BUNDLED_USER_MODELS=' + JSON.stringify(models) + ';})(typeof window!=="undefined"?window:globalThis);\n';
}

function generate(root = path.resolve(__dirname, '..')) {
  const models = readModels(path.join(root, 'assets/user-models'));
  fs.writeFileSync(path.join(root, 'assets/user-models.js'), catalogScript(models));
  return models;
}

function storeModel(root, model) {
  library.validate(model);
  const bytes = JSON.stringify(model);
  if (Buffer.byteLength(bytes) > 8000000) throw Error('El modelo supera el límite de 8 MB.');
  const directory = path.join(root, 'assets/user-models');
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, `${model.num}.json`);
  if (fs.existsSync(target)) {
    const { isDeepStrictEqual } = require('node:util');
    if (!isDeepStrictEqual(JSON.parse(fs.readFileSync(target, 'utf8')), model)) {
      throw Error('Ya existe otra versión con ese identificador.');
    }
  } else {
    const temporary = `${target}.tmp`;
    fs.writeFileSync(temporary, bytes, { flag: 'wx' });
    fs.renameSync(temporary, target);
  }
  generate(root);
  return { warnings: [], catalogPath: directory };
}

if (require.main === module) console.log(`Biblioteca integrada: ${generate().length} modelos.`);
module.exports = { readModels, catalogScript, generate, storeModel };
