'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = name => path.join(root, 'src', 'js', name + '.js');
const wasm = name => fs.readFileSync(path.join(root, 'src', 'wasm', name + '.wasm'), 'base64');
const library = () => fs.readFileSync(path.join(root, 'assets', 'library.gz'), 'base64');
const sample = name => path.resolve(process.env.FY_SAMPLES || 'D:/QQ文件', name + '.litematic');
function outputDir(group) {
  const dir = path.join(root, 'outputs', 'tests', group);
  fs.mkdirSync(dir, {recursive: true});
  return dir;
}
module.exports = {source, wasm, library, sample, outputDir};
