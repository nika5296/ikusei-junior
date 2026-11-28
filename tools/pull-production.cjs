// Safe, read-only production export. Run from an authenticated local checkout.
// Usage: node tools/pull-production.cjs
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const cfg = JSON.parse(fs.readFileSync(path.join(root,'.clasp.json'),'utf8'));
if (!cfg.scriptId) throw new Error('No scriptId in .clasp.json');
const dest = fs.mkdtempSync(path.join(os.homedir(),'ikusei-production-'));
if (process.platform !== 'win32') fs.chmodSync(dest,0o700);
function run(args, out) {
  // npm on Windows requires shell for its .cmd shim; args are fixed literals.
  const result = spawnSync('clasp',args,{cwd:dest,encoding:'utf8',shell:process.platform==='win32'});
  if (result.error || result.status !== 0) throw new Error('clasp '+args[0]+' failed. Check local installation/login/API access. '+(result.error?.message||result.stderr||''));
  if (out) fs.writeFileSync(path.join(dest,out),result.stdout,{mode:0o600});
  return result.stdout;
}
function walk(dir) {
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(x => x.isDirectory() ? walk(path.join(dir,x.name)) : [path.join(dir,x.name)]);
}
// Write only the project pointer, never OAuth credentials.
fs.writeFileSync(path.join(dest,'.clasp.json'),JSON.stringify({scriptId:cfg.scriptId,rootDir:'src'},null,2),{mode:0o600});
fs.mkdirSync(path.join(dest,'src'));
run(['pull']);
run(['list-deployments'],'deployments.txt');
run(['list-versions'],'versions.txt');
const files=walk(path.join(dest,'src'));
if (!files.some(x=>path.basename(x)==='appsscript.json') || !files.some(x=>/SiblingShare\.(gs|js)$/.test(x))) throw new Error('Incomplete production source. Do not deploy.');
const manifest=files.map(x=>({file:path.relative(path.join(dest,'src'),x),sha256:crypto.createHash('sha256').update(fs.readFileSync(x)).digest('hex')})).sort((a,b)=>a.file.localeCompare(b.file));
fs.writeFileSync(path.join(dest,'source-hashes.json'),JSON.stringify(manifest,null,2),{mode:0o600});
console.log('Production export completed (read-only).');
console.log('Private directory: '+dest);
console.log('Source files: '+files.length);
console.log('Review and sanitize secrets before importing source into Git. This command never pushes or deploys.');
