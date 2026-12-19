import { Setting } from 'obsidian';
import IconButtonComponent from 'src/components/IconButtonComponent.js';
import { IconSearchResult } from 'src/components/IconSearchComponent.js';

export default class IconSearchResultsSetting extends Setting {
	private color: string | null = null;
	private limit = 50;
	private results: IconSearchResult[] = [];
	private readonly observer: IntersectionObserver;
	private forEachCallback: ((button: IconButtonComponent, result: IconSearchResult) => void) | null = null;

	// Components
	private readonly iconButtons: IconButtonComponent[] = [];
	private placeholderButton: IconButtonComponent | null = null;

	constructor(containerEl: HTMLElement) {
		super(containerEl);
		this.setClass('iconic-search-results');
		this.settingEl.tabIndex = 0;
		this.infoEl.remove();
		// Load the next batch as the last button approaches the visible area.
		this.observer = new IntersectionObserver(entries => {
			if (entries.some(entry => entry.isIntersecting && entry.target === this.controlEl.lastElementChild)) {
				this.renderBatch(this.iconButtons.length);
			}
		}, { root: this.settingEl, rootMargin: '0px 0px 80px' });
	}

	/**
	 * Set the color of all icons.
	 */
	setColor(color: string | null): this {
		this.color = color;
		for (const iconButton of this.iconButtons) {
			iconButton.setColor(color);
		}
		return this;
	}

	/**
	 * Limit typed search results and use the same batch size when browsing.
	 */
	setLimit(limit: number): this {
		this.limit = Math.max(10, Math.min(limit, 300));

		return this;
	}

	/**
	 * Start at the top whenever the query or enabled collections change.
	 */
	setResults(results: IconSearchResult[], browsing: boolean): void {
		this.results = browsing ? results : results.slice(0, this.limit);
		this.settingEl.scrollTop = 0;
		this.settingEl.scrollLeft = 0;
		const keep = Math.min(this.limit, this.results.length);
		for (const button of this.iconButtons.splice(keep)) {
			button.extraSettingsEl.remove();
		}

		if (this.results.length) {
			this.placeholderButton?.extraSettingsEl.remove();
			this.placeholderButton = null;
		} else if (!this.placeholderButton) {
			this.placeholderButton = new IconButtonComponent(this.controlEl)
				.setClass('iconic-invisible')
				.setClass('iconic-search-result');
		}
		this.renderBatch(0);
	}

	private renderBatch(start: number): void {
		this.observer.disconnect();
		const batch = this.results.slice(start, start + this.limit);
		for (const [offset, result] of batch.entries()) {
			const button = this.iconButtons[start + offset] ??= new IconButtonComponent(this.controlEl);
			button
				.setIcon(result[0])
				.setColor(this.color)
				.setClass('iconic-search-result')
				.setClass('iconic-icon');
			this.forEachCallback?.(button, result);
		}

		const last = this.controlEl.lastElementChild;
		if (last && this.iconButtons.length < this.results.length) this.observer.observe(last);
	}

	disconnect(): void {
		this.observer.disconnect();
	}

	/**
	 * Set a callback for each icon button.
	 */
	forEach(callback: (iconButton: IconButtonComponent, result: IconSearchResult) => void): this {
		this.forEachCallback = callback;
		return this;
	}
}
