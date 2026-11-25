require('./prepare-user-library')();
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
require('./model-catalog').generate(root);
for (const match of fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
  if (!/^https?:/.test(match[1]) && !fs.existsSync(path.join(root, match[1]))) {
    throw Error(`Falta un recurso de la aplicación: ${match[1]}`);
  }
}
const output = path.join(root, 'web-dist');
fs.mkdirSync(output, {recursive: true});
for (const file of ['index.html', 'styles.css', 'app.js', 'client-publishing.js', 'dieline-engine.js', 'cad-io.js', 'artwork-layout.js', 'library-models.js', 'vector-cad.js', 'artios-assets.js']) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}
// Copy files individually: on Windows cpSync can fail when the destination
// directory already exists even though its files are writable.
function copyDirectory(source, destination) {
  fs.mkdirSync(destination, {recursive: true});
  for (const entry of fs.readdirSync(source, {withFileTypes: true})) {
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) {
      if (fs.existsSync(to)) fs.chmodSync(to, 0o666);
      fs.copyFileSync(from, to);
    }
  }
}
copyDirectory(path.join(root, 'assets'), path.join(output, 'assets'));
console.log('Interfaz y catálogo preparados para Tauri.');
