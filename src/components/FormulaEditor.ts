import { App, SuggestModal, setIcon } from 'obsidian';
import { compileFormula, formulaHelp, FormulaHelp, FormulaPage } from 'src/formula/Expression.js';

/** Use the same catalogue for the searchable reference and inline completions. */
class FormulaReference extends SuggestModal<FormulaHelp> {
	constructor(
		app: App,
		private readonly entries: FormulaHelp[],
		private readonly insert: (entry: FormulaHelp) => void,
		empty: boolean,
	) {
		super(app);
		this.modalEl.addClass('iconic-formula-reference');
		this.setPlaceholder('Search functions, values and operators…');
		this.inputEl.setAttribute('aria-label', 'Search the formula reference');
		this.setInstructions([
			{ command: '↑ ↓', purpose: 'Navigate' },
			{ command: '↵', purpose: empty ? 'Insert example' : 'Insert at cursor' },
			{ command: 'Esc', purpose: 'Close' },
		]);
	}

	getSuggestions(query: string): FormulaHelp[] {
		const filter = query.toLowerCase().trim();
		const terms = filter.split(/\s+/);
		// A search for "read" should surface read() ahead of examples that call it.
		const rank = (entry: FormulaHelp) => {
			const name = entry.name.toLowerCase();
			return name === filter ? 0 : name.startsWith(filter) ? 1 : 2;
		};
		return this.entries.filter(({ signature, description, example }) => {
			const text = [signature, description, example].join(' ').toLowerCase();
			return terms.every(term => text.includes(term));
		}).sort((a, b) => rank(a) - rank(b));
	}

	renderSuggestion(entry: FormulaHelp, el: HTMLElement): void {
		el.createEl('strong', { text: entry.signature });
		el.createDiv({ text: entry.description });
		el.createEl('code', { text: entry.example });
	}

	onChooseSuggestion(entry: FormulaHelp): void {
		this.insert(entry);
	}
}

/** Find an identifier at the caret, ignoring quoted paths, strings and regexes. */
function tokenAtCaret(input: HTMLTextAreaElement): string | null {
	if (input.selectionStart !== input.selectionEnd) return null;
	const before = input.value.slice(0, input.selectionStart);
	let delimiter = '';
	let charClass = false;
	for (let i = 0; i < before.length; i++) {
		const ch = before[i]!;
		if (delimiter) {
			if (ch === '\\') i++;
			else if (delimiter === '/' && ch === '[') charClass = true;
			else if (ch === ']') charClass = false;
			else if (ch === delimiter && !charClass) delimiter = '';
		} else if (ch === '"' || ch === "'" || ch === '/') {
			delimiter = ch;
		}
	}
	if (delimiter || /\/[a-z]+$/i.test(before)) return null;
	return before.match(/[a-z_][\w.]*$/i)?.[0] ?? '';
}

let editorCount = 0;

/** A single Boolean condition, with local validation and keyboard completion. */
export default class FormulaEditor {
	readonly inputEl: HTMLTextAreaElement;
	private readonly statusEl: HTMLElement;
	private readonly listEl: HTMLElement;
	private readonly entries: FormulaHelp[];
	private reference?: FormulaReference;
	private suggestions: FormulaHelp[] = [];
	private active = 0;
	private error = '';

	constructor(
		private readonly containerEl: HTMLElement,
		private readonly page: FormulaPage,
		value: string,
		private readonly onChange: (value: string) => void,
		app: App,
	) {
		const id = 'iconic-formula-' + ++editorCount;
		this.entries = formulaHelp(page);
		containerEl.addClass('iconic-formula');
		const help = containerEl.createEl('button', { cls: 'iconic-formula-help', attr: { type: 'button', 'aria-haspopup': 'dialog' } });
		setIcon(help.createSpan(), 'lucide-book-open');
		help.createSpan({ text: 'Functions' });
		help.onclick = () => {
			const empty = !this.inputEl.value.trim();
			this.reference = new FormulaReference(app, this.entries, entry => this.insert(entry, empty), empty);
			this.reference.open();
		};

		const body = containerEl.createDiv({ cls: 'iconic-formula-body' });
		this.inputEl = body.createEl('textarea', {
			cls: 'iconic-formula-input',
			attr: {
				rows: 3, spellcheck: false, autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off',
				'aria-label': 'Formula', 'aria-autocomplete': 'list', 'aria-controls': id + '-list',
				'aria-describedby': id + '-status',
				placeholder: page === 'file' ? 'file.extension === "pdf" && file.size > 5000000' : 'contains(read("README.md"), "Draft")',
			},
		});
		this.inputEl.value = value;
		this.listEl = body.createDiv({ cls: 'iconic-formula-suggestions', attr: {
			id: id + '-list', role: 'listbox', 'aria-label': 'Formula suggestions', hidden: true,
		} });
		this.statusEl = body.createDiv({ cls: 'iconic-formula-status', attr: {
			id: id + '-status', role: 'status',
		} });
		this.validate();
		this.inputEl.oninput = event => {
			if ((event as InputEvent).isComposing) return;
			this.validate();
			this.complete();
			this.onChange(this.inputEl.value);
		};
		this.inputEl.onkeydown = event => this.onKeyDown(event);
		this.inputEl.onblur = this.inputEl.onclick = () => this.dismiss();
	}

	get valid(): boolean {
		return !this.error;
	}

	focus(): void {
		this.inputEl.focus();
	}

	destroy(): void {
		if (this.reference?.containerEl.isConnected) this.reference.close();
		this.containerEl.remove();
	}

	handleEscape(): boolean {
		if (!this.suggestions.length) return false;
		this.dismiss();
		return true;
	}

	private validate(): void {
		try {
			compileFormula(this.inputEl.value, this.page);
			this.error = '';
		} catch (error) {
			this.error = error instanceof Error ? error.message : 'Invalid formula';
		}
		this.inputEl.setAttribute('aria-invalid', String(!this.valid));
		this.statusEl.toggleClass('is-error', !this.valid && !!this.inputEl.value.trim());
		this.statusEl.setText(!this.inputEl.value.trim()
			? 'Choose a function or enter a formula that returns true or false.'
			: this.error || 'Valid formula');
	}

	private dismiss(): void {
		this.suggestions = [];
		this.listEl.empty();
		this.listEl.hidden = true;
		this.inputEl.removeAttribute('aria-activedescendant');
	}

	private complete(manual = false): void {
		this.dismiss();
		const token = tokenAtCaret(this.inputEl)?.toLowerCase();
		if (token === undefined || (!token && !manual)) return;
		this.suggestions = this.entries.filter(({ name, insert }) =>
			name.toLowerCase().startsWith(token) && (manual || insert !== token));
		if (!this.suggestions.length) return;
		this.listEl.hidden = false;
		this.suggestions.forEach((entry, index) => {
			const option = this.listEl.createDiv({ attr: { id: this.listEl.id + '-' + index, role: 'option' } });
			option.createEl('strong', { text: entry.signature });
			option.createDiv({ text: entry.description });
			// Keep the text selection intact until click.
			option.onmousedown = event => event.preventDefault();
			option.onclick = () => this.insert(entry);
		});
		this.setActive(0);
	}

	private setActive(index: number): void {
		this.listEl.children[this.active]?.setAttribute('aria-selected', 'false');
		this.active = (index + this.suggestions.length) % this.suggestions.length;
		const option = this.listEl.children[this.active]!;
		option.setAttribute('aria-selected', 'true');
		this.inputEl.setAttribute('aria-activedescendant', option.id);
		option.scrollIntoView({ block: 'nearest' });
	}

	private onKeyDown(event: KeyboardEvent): void {
		if (event.isComposing || event.defaultPrevented) return;
		if (event.ctrlKey && event.code === 'Space') {
			this.complete(true);
		} else if (!this.suggestions.length) return;
		else if (event.key === 'Escape') this.dismiss();
		else if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
		else if (event.key === 'ArrowUp') this.setActive(this.active - 1);
		else if (event.key === 'ArrowDown') this.setActive(this.active + 1);
		else if (event.key === 'Tab' || event.key === 'Enter') this.insert(this.suggestions[this.active]!);
		else {
			this.dismiss();
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	}

	private insert(entry: FormulaHelp, example = false): void {
		const input = this.inputEl;
		const token = tokenAtCaret(input);
		let start = input.selectionStart;
		let end = input.selectionEnd;
		if (token && entry.name.toLowerCase().startsWith(token.toLowerCase())) {
			start -= token.length;
			end += input.value.slice(end).match(/^[\w.]*/)?.[0].length ?? 0;
		}
		// Preserve arguments when completing a function name in an existing call.
		const keepArgs = entry.insert.startsWith(entry.name + '(') && /^\s*\(/.test(input.value.slice(end));
		const value = example ? entry.example : keepArgs ? entry.name : entry.insert;
		this.dismiss();
		input.focus();
		input.setRangeText(value, start, end, 'end');
		const quoted = /"([^"]+)"/.exec(value);
		if (quoted) input.setSelectionRange(start + quoted.index + 1, start + quoted.index + quoted[0].length - 1);
		this.validate();
		this.onChange(input.value);
	}
}
