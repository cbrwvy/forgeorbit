import { expect, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { patchBundleInfoPlist } from './macos-bundle-metadata.ts';
import { json, sha256, verifyProvenance, verifyShipping, writeProvenance } from './release-metadata.ts';
import { renameStableDmg } from './rename-dmg.ts';
import { resolveDataDir } from '../src/bun/data-dir.ts';
import { macBundleVersion, updateDecision, type BuildMetadata } from '../src/shared/release-version.ts';

function fixture(root:string, version:string, buildNumber:number, hash = 'sdk-'+buildNumber) {
 const app=path.join(root,'ForgeOrbit.app'),resources=path.join(app,'Contents/Resources');mkdirSync(resources,{recursive:true});
 const metadata:BuildMetadata={schemaVersion:1,productVersion:version,buildNumber,macBundleVersion:macBundleVersion(buildNumber),sourceRevision:String(buildNumber).repeat(40).slice(0,40),sourceTreeSHA256:'b'.repeat(64),sourceDirty:false,channel:'stable',identifier:'app.forgeorbit',platform:'macos',arch:'arm64',builtAt:'2026-10-28T00:00:00.000Z'};
 writeFileSync(path.join(app,'Contents/Info.plist'),patchBundleInfoPlist('<plist><dict><key>CFBundleIdentifier</key>\n    <string>app.forgeorbit</string></dict></plist>',version,buildNumber));
 writeFileSync(path.join(resources,'forgeorbit-build.json'),json(metadata));writeFileSync(path.join(resources,'version.json'),json({version,hash,identifier:metadata.identifier,channel:'stable'}));
 writeFileSync(path.join(resources,'inert-payload.txt'),'Synthetic unsigned metadata fixture '+version);
 return {app,metadata,receipt:writeProvenance(app,root,metadata)};
}
test('detached final inventory binds embedded source, plist, SDK hash, modes and payload; tampering is refused',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'fo-provenance-')),f=fixture(root,'1.0.3',4);
 expect(verifyProvenance(f.app,root).artifactManifestSHA256).toBe(f.receipt.artifactManifestSHA256);
 const payload=path.join(f.app,'Contents/Resources/inert-payload.txt'),original=readFileSync(payload);writeFileSync(payload,'changed');expect(()=>verifyProvenance(f.app,root)).toThrow('inventory');writeFileSync(payload,original);
 // Toggle one bit even with a private umask, where the original mode is already 0600.
 const mode = (statSync(payload).mode & 0o777) ^ 0o100;
 chmodSync(payload,mode);expect(()=>verifyProvenance(f.app,root)).toThrow('inventory');
});
test('offline replacement of two unsigned metadata fixtures preserves actual synthetic SQLite data and default root',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'fo-version-upgrade-'));const a=fixture(path.join(root,'old'),'1.0.2',3),b=fixture(path.join(root,'next'),'1.0.3',4);
 expect(updateDecision(a.metadata,'sdk-3',{version:'1.0.3',hash:'sdk-4',forgeorbit:{...b.metadata,artifactManifestSHA256:b.receipt.artifactManifestSHA256}})).toBe('upgrade');
 expect(()=>updateDecision(b.metadata,'sdk-4',{version:'1.0.2',hash:'sdk-3',forgeorbit:{...a.metadata,artifactManifestSHA256:a.receipt.artifactManifestSHA256}})).toThrow('downgrade');
 const home=path.join(root,'Home With Spaces'),data=resolveDataDir({platform:'darwin',home,env:{}});mkdirSync(data,{recursive:true,mode:0o700});
 const file=path.join(data,'agetor.sqlite');const db=new Database(file);db.exec('PRAGMA journal_mode=WAL; CREATE TABLE synthetic_records(kind TEXT,id TEXT PRIMARY KEY, payload TEXT);');
 for(const kind of ['Task','Run','Turn','Journal'])db.run('INSERT INTO synthetic_records VALUES(?,?,?)',[kind,kind+'-durable-id','synthetic '+kind]);
 const before=db.query('SELECT * FROM synthetic_records ORDER BY id').all();db.close();
 const installed=path.join(root,'Installed.app');cpSync(a.app,installed,{recursive:true});renameSync(installed,path.join(root,'Old-retained.app'));cpSync(b.app,installed,{recursive:true});
 expect(verifyProvenance(installed,path.dirname(b.app)).metadata.productVersion).toBe('1.0.3');
 const reopened=new Database(file);expect(reopened.query('SELECT * FROM synthetic_records ORDER BY id').all()).toEqual(before);expect(reopened.query('PRAGMA integrity_check').get()).toEqual({integrity_check:'ok'});reopened.close();
 expect(resolveDataDir({platform:'darwin',home,env:{}})).toBe(data);
});
test('shipping receipt binds final archives and feed to the runtime manifest',()=>{
 const root = mkdtempSync(path.join(tmpdir(), 'fo-shipping-'));
 try {
   const receipt = path.join(root, 'receipt'), out = path.join(root, 'artifacts');
   const hash = 'sdk4', f = fixture(receipt, '1.0.3', 4, hash);
   mkdirSync(out);
   const dmg = 'ForgeOrbit-arm64.dmg', archive = 'stable-macos-arm64-ForgeOrbit.app.tar.zst';
   writeFileSync(path.join(out, 'macos-arm64-ForgeOrbit.dmg'), 'inert DMG');
   expect(() => renameStableDmg(out, { ...f.metadata, channel: 'dev', previewBuild: true })).toThrow('stable');
   renameStableDmg(out, f.metadata);
   expect(readFileSync(path.join(out, dmg), 'utf8')).toBe('inert DMG');
   const tar = Buffer.from('synthetic tar bytes'), compressed = Bun.zstdCompressSync(tar);
   renameSync(f.app, path.join(receipt, 'inspected.app'));
   const wrapper = path.join(f.app, 'Contents/Resources', hash + '.tar.zst');
   mkdirSync(path.dirname(wrapper), { recursive: true });
   writeFileSync(wrapper, compressed);
   writeFileSync(path.join(out, archive), compressed);
   writeFileSync(path.join(out, 'forgeorbit-artifact-manifest.json'), readFileSync(path.join(receipt, 'forgeorbit-artifact-manifest.json')));
   const shipped = [dmg, archive].map(name => ({ name, sha256: sha256(readFileSync(path.join(out, name))) }));
   writeFileSync(path.join(out, 'forgeorbit-provenance.json'), json({ ...f.receipt, shipped }));
   const feedPath = path.join(out, 'stable-macos-arm64-update.json');
   const feed = { schemaVersion: 1, identifier: f.metadata.identifier, channel: 'stable', version: '1.0.3', hash,
     platform: 'macos', arch: 'arm64', artifact: { file: archive },
     forgeorbit: { ...f.metadata, artifactManifestSHA256: f.receipt.artifactManifestSHA256 } };
   const checksumPath = path.join(out, 'stable-macos-arm64-checksum.json');
   const checksum = { hash, tarSha256: sha256(tar), tarSize: tar.length };
   const verify = () => verifyShipping(out, receipt);
   writeFileSync(feedPath, json(feed));
   expect(verify).toThrow('checksum.json');
   writeFileSync(checksumPath, json(checksum));
   expect(verify().metadata).toEqual(f.metadata);
   for (const change of [
     { hash: 'other' }, { schemaVersion: 2 }, { identifier: 'app.forgeorbit.qa' }, { channel: 'dev' },
     { arch: 'x64' }, { platform: 'win' }, { version: '1.0.2' }, { artifact: { file: '../' + archive } },
     { artifact: { file: archive, tarSha256: 'a'.repeat(64), tarSize: 1 } },
     { forgeorbit: { ...feed.forgeorbit, artifactManifestSHA256: 'a'.repeat(64) } },
   ]) {
     writeFileSync(feedPath, json({ ...feed, ...change }));
     expect(verify).toThrow('feed');
   }
   writeFileSync(feedPath, json(feed));
   for (const change of [{ hash: 'other' }, { tarSha256: sha256(compressed) }, { tarSize: tar.length + 1 }]) {
     writeFileSync(checksumPath, json({ ...checksum, ...change }));
     expect(verify).toThrow('tar checksum');
   }
   writeFileSync(checksumPath, json(checksum));
   writeFileSync(wrapper, 'modified wrapper');
   expect(verify).toThrow('wrapper archive');
   writeFileSync(wrapper, compressed);
   writeFileSync(path.join(out, dmg), 'modified DMG');
   expect(verify).toThrow('bytes/hash');
 } finally {
   rmSync(root, { recursive: true });
 }
});
test('stable DMG naming rejects a non-stable installer or existing download', () => {
 const root = mkdtempSync(path.join(tmpdir(), 'fo-dmg-'));
 try {
   const { metadata } = fixture(root, '1.0.3', 4);
   const wrong = path.join(root, 'dev-macos-arm64-ForgeOrbit.dmg');
   writeFileSync(wrong, 'dev');
   expect(() => renameStableDmg(root, metadata)).toThrow('stable DMG');
   renameSync(wrong, path.join(root, 'macos-arm64-ForgeOrbit.dmg'));
   const existing = path.join(root, 'ForgeOrbit-arm64.dmg');
   writeFileSync(existing, 'retained');
   expect(() => renameStableDmg(root, metadata)).toThrow('stable DMG');
   expect(readFileSync(existing, 'utf8')).toBe('retained');
 } finally {
   rmSync(root, { recursive: true });
 }
});
