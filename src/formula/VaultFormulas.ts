import { App, EventRef, TAbstractFile, TFile, TFolder } from 'obsidian';
import { compileFormula, FormulaPage, FormulaValue } from './Expression.js';
import RegexWorker from './RegexWorker.js';

const TEXT_TYPES = new Set('md txt canvas base json jsonl csv tsv xml yaml yml html htm css js ts jsx tsx svg py sh sql toml ini log org rtf tex exalidraw'.split(' '));
const MAX_BYTES = 2 * 1024 * 1024;

interface Program {
	page: FormulaPage;
	source: string;
	test?: ReturnType<typeof compileFormula>;
	results: Map<string, Result>;
}
interface Result {
	program: Program;
	id: string;
	dependencies: Set<string>;
	value?: boolean;
}

// A formula can request a note only after a cheap path or metadata test has passed.
// Suspend that item, load its text, then retry the same pure expression.
class TextRequest {
	constructor(readonly file: TFile) {}
}
class RegexRequest {
	constructor(readonly text: string, readonly pattern: RegExp) {}
}
const unavailable = Symbol('Unavailable formula input');

function relativePath(folder: TFolder, path: string): string {
	if (!path || path.length > 4096 || path.includes('\\') || path.includes('\0')) throw unavailable;
	const parts = path.startsWith('/') || folder.isRoot() ? [] : folder.path.split('/');
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (!parts.pop()) throw unavailable;
		} else parts.push(part);
	}
	return parts.join('/') || '/';
}

/** Cache only match decisions and their dependencies. Draft rules get their own instance. */
export default class VaultFormulas {
	private readonly programs = new Map<string, Program>();
	private readonly dependencies = new Map<string, Set<Result>>();
	private readonly changed = new Set<string>();
	private readonly events: EventRef[];
	private readonly metadataEvent: EventRef;
	private readonly queue = new Set<Result>();
	private readonly reads = new Map<string, Promise<string>>();
	private readonly fileCounts = new Map<string, number>();
	private readonly regex = new RegexWorker();
	private active = 0;
	private timer?: number;
	private closed = false;
	regexInterrupted = false;

	constructor(private readonly app: App, private readonly onChange: (ids: Set<string>) => void) {
		const { vault, metadataCache } = app;
		this.events = [
			vault.on('modify', file => this.invalidate(file.path)),
			vault.on('create', file => this.structureChanged(file)),
			vault.on('delete', file => this.structureChanged(file)),
			vault.on('rename', (file, oldPath) => this.structureChanged(file, oldPath)),
		];
		this.metadataEvent = metadataCache.on('changed', file => this.invalidate('property\0' + file.path));
	}

	get pending(): boolean {
		return this.active > 0 || this.queue.size > 0;
	}

	/** Discard old drafts and disabled rules, including any scheduled work. */
	retain(page: FormulaPage, sources: Set<string>): void {
		for (const [key, program] of this.programs) {
			if (program.page !== page || sources.has(program.source)) continue;
			for (const result of program.results.values()) this.forget(result);
			this.programs.delete(key);
		}
		// Keep listening for a first file or folder even if there are no current candidates.
		for (const source of sources) this.compile(page, source);
		if (!this.programs.size) this.fileCounts.clear();
	}

	private compile(page: FormulaPage, source: string): Program {
		const key = page + source;
		let program = this.programs.get(key);
		if (!program) {
			program = { page, source, results: new Map() };
			this.programs.set(key, program);
			// Malformed rules from synced settings must not prevent other rules loading.
			try { program.test = compileFormula(source, page); } catch { return program; }
		}
		return program;
	}

	check(item: TAbstractFile, source: string): boolean | undefined {
		if (this.closed) return;
		const program = this.compile(item instanceof TFolder ? 'folder' : 'file', source);
		if (!program.test) return;
		let result = program.results.get(item.path);
		if (!result) {
			result = { program, id: item.path, dependencies: new Set() };
			program.results.set(item.path, result);
			this.watch(result, item.path);
			try {
				result.value = this.evaluate(result, item);
			} catch (error) {
				if (error instanceof TextRequest || error instanceof RegexRequest) {
					this.queue.add(result);
					this.pump();
				}
			}
		}
		return result.value;
	}

	private evaluate(result: Result, item: TAbstractFile, texts?: Map<string, string>, tests?: Map<RegExp, boolean>): boolean {
		const file = item instanceof TFile ? item : null;
		const folder = item instanceof TFolder ? item : item.parent;
		if (!folder) throw unavailable;
		const target = (path: FormulaValue | undefined) => {
			if (typeof path !== 'string') throw unavailable;
			const id = relativePath(folder, path);
			this.watch(result, id); // Watch missing files too, so creation activates a rule.
			return this.app.vault.getAbstractFileByPath(id);
		};
		const read = (note: TAbstractFile | null): string => {
			if (!(note instanceof TFile) || !TEXT_TYPES.has(note.extension.toLowerCase()) || note.stat.size > MAX_BYTES) throw unavailable;
			const text = texts?.get(note.path);
			if (text === undefined) throw new TextRequest(note);
			return text;
		};
		return result.program.test!({ resolve: (name, args) => {
			switch (name) {
				case 'file.name': return file!.basename;
				case 'file.filename': return file!.name;
				case 'file.path': return file!.path;
				case 'file.extension': return file!.extension;
				case 'file.size': return file!.stat.size;
				case 'file.text': return read(file);
				case 'file.parent.name':
				case 'folder.name': return folder.name;
				case 'file.parent.path':
				case 'folder.path': return folder.path;
				case 'folder.files.length':
				case 'folder.folders.length': {
					const key = folder.isRoot() ? '/' : folder.path + '/';
					this.watch(result, key);
					let count = this.fileCounts.get(key);
					if (count === undefined) {
						count = folder.children.filter(child => child instanceof TFile).length;
						this.fileCounts.set(key, count);
					}
					return name === 'folder.files.length' ? count : folder.children.length - count;
				}
				case 'folder.hasFile': return target(args[0]) instanceof TFile;
				case 'exists': return !!target(args[0]);
				case 'read': return read(target(args[0]));
				case 'matches': {
					const [text, pattern] = args;
					if (typeof text !== 'string' || !(pattern instanceof RegExp)) throw unavailable;
					const matched = tests?.get(pattern);
					if (matched === undefined) throw new RegexRequest(text, pattern);
					return matched;
				}
				case 'property': {
					const note = args.length === 1 ? file : target(args[0]);
					const key = args[args.length - 1];
					if (!(note instanceof TFile) || typeof key !== 'string') throw unavailable;
					this.watch(result, 'property\0' + note.path);
					const props = this.app.metadataCache.getFileCache(note)?.frontmatter;
					if (!props) return null;
					const entry = Object.keys(props).find(k => k.toLowerCase() === key.toLowerCase());
					if (!entry || entry === 'position') return null;
					const value: unknown = props[entry];
					if (Array.isArray(value)) return value.filter(v => typeof v === 'string');
					if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
					return null;
				}
				default: throw unavailable;
			}
		} });
	}

	private pump(): void {
		while (this.active < 6 && this.queue.size) {
			const result = this.queue.values().next().value!;
			this.queue.delete(result);
			this.active++;
			void this.load(result).finally(() => {
				this.active--;
				if (!this.closed) this.pump();
			});
		}
		if (!this.pending) this.reads.clear();
	}

	private async load(result: Result): Promise<void> {
		const texts = new Map<string, string>();
		const tests = new Map<RegExp, boolean>();
		while (!this.closed && result.program.results.get(result.id) === result) {
			const item = this.app.vault.getAbstractFileByPath(result.id);
			if (!item) return;
			try {
				result.value = this.evaluate(result, item, texts, tests);
				break;
			} catch (error) {
				if (error instanceof RegexRequest) {
					try { tests.set(error.pattern, await this.regex.test(error.text, error.pattern)); }
					catch {
						this.regexInterrupted = true;
						break;
					}
					continue;
				}
				if (!(error instanceof TextRequest) || texts.size >= 16) break;
				const { path } = error.file;
				try {
					let read = this.reads.get(path);
					if (!read) {
						read = this.app.vault.cachedRead(error.file);
						// Bound retained text even when a rule checks thousands of notes.
						if (this.reads.size >= 12) this.reads.delete(this.reads.keys().next().value!);
						this.reads.set(path, read);
					}
					texts.set(path, await read);
				} catch { break; }
			}
		}
		this.notify(result.id);
	}

	private watch(result: Result, path: string): void {
		if (result.dependencies.has(path)) return;
		result.dependencies.add(path);
		let set = this.dependencies.get(path);
		if (!set) this.dependencies.set(path, set = new Set());
		set.add(result);
	}

	private forget(result: Result): void {
		this.queue.delete(result);
		result.program.results.delete(result.id);
		for (const path of result.dependencies) {
			const set = this.dependencies.get(path);
			set?.delete(result);
			if (!set?.size) this.dependencies.delete(path);
		}
	}

	private invalidate(path: string): void {
		this.fileCounts.delete(path);
		this.reads.delete(path);
		for (const result of this.dependencies.get(path) ?? []) {
			this.forget(result);
			this.notify(result.id);
		}
	}

	private structureChanged(item: TAbstractFile, oldPath?: string): void {
		if (!this.programs.size) return;
		for (const path of oldPath ? [oldPath, item.path] : [item.path]) {
			this.invalidate(path);
			this.invalidate(path.slice(0, path.lastIndexOf('/') + 1) || '/');
			this.notify(path);
		}
	}

	private notify(path: string): void {
		if (this.closed) return;
		this.changed.add(path);
		if (this.timer !== undefined) return;
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			const paths = new Set(this.changed);
			this.changed.clear();
			this.onChange(paths);
		}, 80);
	}

	destroy(): void {
		this.closed = true;
		this.regex.destroy();
		window.clearTimeout(this.timer);
		for (const ref of this.events) this.app.vault.offref(ref);
		this.app.metadataCache.offref(this.metadataEvent);
		this.queue.clear();
		this.reads.clear();
		this.fileCounts.clear();
		this.dependencies.clear();
		this.programs.clear();
	}
}
