'use strict';

// Assemble dist/replay-bookmarklet.js : un seul fichier, chargé par un bookmarklet, qui reprend le code de
// l'extension sans le modifier (ide/, content/) et lui ajoute l'amorce bookmarklet/shim.js.
//   node bookmarklet/build.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const html = read('ide/ide.html');
const body = html.slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('<script'));
if (!body.includes('id="replayRoot"')) throw new Error('ide.html : bloc #replayRoot introuvable');

const sources = {
  css: read('ide/ide.css'),
  body,
  // Une seule évaluation, pour que les fichiers partagent leurs déclarations comme des <script> successifs.
  panel: ['ide/commands.js', 'ide/project.js', 'ide/engine.js', 'ide/logview.js', 'ide/ide.js'].map(read).join('\n;\n'),
  content: ['content/locators.js', 'content/content.js'].map(read).join('\n;\n')
};

const version = JSON.parse(read('manifest.json')).version;
const out = '/* Replay ' + version + ' (mode bookmarklet) — fichier généré par « node bookmarklet/build.js » à partir\n' +
  '   des sources de l\'extension : ne pas le modifier à la main. */\n' +
  '(function () {\n\'use strict\';\nconst REPLAY_SOURCES = ' + JSON.stringify(sources) + ';\n' +
  read('bookmarklet/shim.js') + '\n})();\n';

// Vérifie que le résultat se compile, et que chaque partie aussi.
new Function(out);
new Function(sources.panel);
new Function(sources.content);

// Le bookmarklet qui charge ce fichier, sur une seule ligne (adresse du marque-page).
const loader = read('bookmarklet/charger-replay.js')
  .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').map(l => l.trim()).filter(Boolean).join(' ')
  .replace(/^javascript:/, '');
new Function(loader);
if (/%/.test(loader)) throw new Error('charger-replay.js : « % » serait mal lu dans une adresse javascript:');
fs.writeFileSync(path.join(__dirname, 'charger-replay.txt'), 'javascript:' + loader + '\n');

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'replay-bookmarklet.js'), out);
console.log('dist/replay-bookmarklet.js : ' + Math.round(out.length / 1024) + ' Ko');
