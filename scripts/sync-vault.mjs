// Opt in to updating an existing installation after a successful npm run build.
// Local .vault-sync.json example: {"vault":"/path/My Vault","backup":"/path/backups"}
// Obsidian's CLI must be available. Only the three runtime files are replaced.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';

const config = '.vault-sync.json';
if (!existsSync(config)) process.exit(0);

const { vault, backup } = JSON.parse(readFileSync(config, 'utf8'));
if (!isAbsolute(vault) || !isAbsolute(backup)) throw new Error('Use absolute vault and backup paths.');

const id = 'obsidian-iconic';
const target = join(vault, '.obsidian', 'plugins', id);
const files = ['main.js', 'manifest.json', 'styles.css'];
const readBuild = dir => files.map(file => readFileSync(join(dir, file)));
const previous = readBuild(target);
const next = readBuild('.');
for (const dir of ['.', target]) {
	if (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).id !== id) {
		throw new Error(`Unexpected plugin in ${dir}`);
	}
}
if (next.every((data, i) => data.equals(previous[i]))) {
	console.log(`${id} is already up to date.`);
	process.exit(0);
}

function writeBuild(dir, data) {
	for (const [i, file] of files.entries()) {
		const path = join(dir, file);
		writeFileSync(path, data[i]);
		if (!readFileSync(path).equals(data[i])) throw new Error(`Failed to verify ${path}`);
	}
}

function obsidian(command) {
	const result = execFileSync('obsidian', [`vault=${basename(vault)}`, command, `id=${id}`],
		{ encoding: 'utf8', timeout: 30000 });
	if (/^Error:/mi.test(result)) throw new Error(result.trim());
	return result;
}

function isEnabled() {
	const status = obsidian('plugin').match(/^enabled\s+(true|false)\s*$/m);
	if (!status) throw new Error(`Cannot determine whether ${id} is enabled.`);
	return status[1] === 'true';
}

function reload() {
	obsidian('plugin:reload');
	if (!isEnabled()) throw new Error(`${id} did not reload.`);
}

const enabled = isEnabled();
mkdirSync(backup, { recursive: true });
const saved = mkdtempSync(join(backup, 'before-sync-'));
writeBuild(saved, previous);
try {
	writeBuild(target, next);
	if (enabled) reload();
	console.log(`Updated ${id}. Previous build saved in ${saved}`);
} catch (error) {
	console.error(`Restoring the previous build from ${saved}`);
	writeBuild(target, previous);
	if (enabled) reload();
	throw error;
}
