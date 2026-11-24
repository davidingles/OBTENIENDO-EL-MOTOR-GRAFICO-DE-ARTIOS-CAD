// Smoke check against the real local server; re-saving an existing model is idempotent.
const {spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const {readModels} = require('./model-catalog');

(async () => {
  const root = path.resolve(__dirname, '..');
  const port = 19384;
  const expected = readModels(path.join(root, 'assets/user-models'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd:root, env:{...process.env, PORT:String(port)}, windowsHide:true, stdio:['ignore','pipe','pipe']
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Servidor no disponible')), 8000);
      child.once('error', error => {clearTimeout(timer); reject(error);});
      child.stdout.once('data', () => {clearTimeout(timer); resolve();});
      child.once('exit', code => {clearTimeout(timer); reject(Error('Servidor cerrado: '+code));});
    });
    const url = `http://127.0.0.1:${port}/api/library-models`;
    let response = await fetch(url);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.models, expected);
    assert.ok(body.models.length);
    response = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body.models[0])});
    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).warnings, []);
    response = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json', Origin:'https://otro.example'}, body:JSON.stringify(body.models[0])});
    assert.equal(response.status, 403);
    response = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
    assert.equal(response.status, 400);
    console.log(`API local verificada: ${expected.length} modelos, guardado y validación.`);
  } finally { child.kill(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
