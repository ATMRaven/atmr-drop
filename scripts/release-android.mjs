#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const bump = process.argv[2] || 'patch';
if (!['patch', 'minor', 'major'].includes(bump)) {
  console.error('Usage: npm run release:android -- [patch|minor|major]');
  process.exit(1);
}

const root = process.cwd();
const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
let [maj, min, pat] = pkg.version.split('.').map(Number);

if (bump === 'major') { maj++; min = 0; pat = 0; }
else if (bump === 'minor') { min++; pat = 0; }
else { pat++; }

const nextVersion = `${maj}.${min}.${pat}`;
const nextCode = maj * 10000 + min * 100 + pat;
console.log(`Bumping ATMR Drop: ${pkg.version} -> ${nextVersion} (versionCode ${nextCode})`);

pkg.version = nextVersion;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

const swPath = path.join(root, 'public', 'sw.js');
if (fs.existsSync(swPath)) {
  const sw = fs.readFileSync(swPath, 'utf8').replace(/drop-pwa-v[0-9.]+/, `drop-pwa-v${nextVersion}`);
  fs.writeFileSync(swPath, sw, 'utf8');
}

const verPath = path.join(root, 'public', 'version.js');
if (fs.existsSync(verPath)) {
  const ver = fs.readFileSync(verPath, 'utf8').replace(/window\.APP_VERSION = '.*?';/, `window.APP_VERSION = '${nextVersion}';`);
  fs.writeFileSync(verPath, ver, 'utf8');
}

const idxPath = path.join(root, 'src', 'index.ts');
if (fs.existsSync(idxPath)) {
  const idx = fs.readFileSync(idxPath, 'utf8').replace(/const APP_VERSION = '.*?';/, `const APP_VERSION = '${nextVersion}';`);
  fs.writeFileSync(idxPath, idx, 'utf8');
}

execSync('npx cap sync android', { stdio: 'inherit' });
execSync('git add package.json public/sw.js public/version.js src/index.ts android/app/src/main/assets', { stdio: 'inherit' });
execSync(`git commit -m "chore(release): v${nextVersion}"`, { stdio: 'inherit' });
execSync(`git tag -a v${nextVersion} -m "ATMR Drop v${nextVersion}"`, { stdio: 'inherit' });
execSync('git push origin main --follow-tags', { stdio: 'inherit' });

console.log(`\nPushed v${nextVersion}! GitHub Actions is now compiling & signing the APK remotely.`);
console.log('Watch progress with: gh run watch');
