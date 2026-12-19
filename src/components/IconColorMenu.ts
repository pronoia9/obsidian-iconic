import { ButtonComponent, ColorComponent, Menu, MenuItem, Modal, Setting, TextComponent } from 'obsidian';
import IconicPlugin, { Item, STRINGS } from 'src/IconicPlugin.js';
import IconColorComponent from 'src/components/IconColorComponent.js';
import ColorUtils, { COLORS } from 'src/utils/ColorUtils.js';

/** Add a quick color choice without opening the icon search dialog. */
export function buildColorMenu(parent: MenuItem, plugin: IconicPlugin, items: Item[]): void {
	parent.setTitle(STRINGS.iconPicker.changeColor).setIcon('lucide-palette');
	if (items[0]?.category !== 'app') parent.setSection('icon');

	// Obsidian supports nested menus but does not expose them in its public typings.
	const submenu = (parent as MenuItem & { setSubmenu?(): Menu }).setSubmenu?.();
	const menu = submenu ?? new Menu();
	if (!submenu) parent.onClick(event => {
		if (event instanceof MouseEvent) menu.showAtMouseEvent(event);
		else menu.showAtPosition({ x: activeWindow.innerWidth / 2, y: activeWindow.innerHeight / 2 });
	});

	let hasRuleColor = false;
	const choices = items.map(item => {
		const rule = plugin.ruleManager?.checkRuling(item.category, item.id);
		if (!rule?.color) return item.color;
		hasRuleColor = true;
		if (plugin.settings.fileIcons[item.id]?.colorRule !== rule.id) return null;
		return item.color ?? 'none';
	});
	const current = choices.every(choice => choice === choices[0]) ? choices[0] : undefined;
	const select = (color: string | null) => plugin.saveIconColor(items, color);

	IconColorComponent.addPresets(menu, Object.entries(STRINGS.iconPicker.colors), current, select);
	menu.addSeparator();
	if (hasRuleColor) {
		menu.addItem(item => item.setTitle(STRINGS.menu.noColor)
			.setChecked(current === 'none')
			.onClick(() => select('none')));
	}
	menu.addItem(item => item.setTitle(STRINGS.menu.defaultColor)
		.setChecked(current === null)
		.onClick(() => select(null)));
	menu.addSeparator();
	menu.addItem(item => item.setTitle(STRINGS.menu.customColor + '…')
		.setChecked(!!current && current !== 'none' && !COLORS.has(current))
		.onClick(() => {
			const first = items[0];
			const initial = first && (plugin.ruleManager?.getDisplayRule(first.category, first.id) ?? first).color;
			new CustomColorDialog(plugin, initial, select).open();
		}));
}

/** A real click on the swatch can open the system picker even from a native Mac menu. */
class CustomColorDialog extends Modal {
	constructor(
		private readonly plugin: IconicPlugin,
		private readonly initial: string | null | undefined,
		private readonly select: (color: string) => void,
	) {
		super(plugin.app);
	}

	onOpen(): void {
		this.plugin.openIconPickers.add(this);
		this.containerEl.addClass('mod-confirmation');
		this.setTitle(STRINGS.menu.customColor);
		const row = new Setting(this.contentEl).setName(STRINGS.ruleEditor.source.color);
		const picker = new ColorComponent(row.controlEl).setValueRgb(ColorUtils.toRgbObject(this.initial));
		const hex = new TextComponent(row.controlEl)
			.setPlaceholder(STRINGS.ruleEditor.enterHexCode)
			.setValue(picker.getValue());
		hex.inputEl.setAttribute('aria-label', STRINGS.ruleEditor.enterHexCode);
		const buttons = this.modalEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText(STRINGS.iconPicker.cancel).onClick(() => this.close());
		const save = new ButtonComponent(buttons).setButtonText(STRINGS.iconPicker.save).setCta()
			.onClick(() => {
				this.select(picker.getValue());
				this.close();
			});
		picker.onChange(value => {
			hex.setValue(value);
			hex.inputEl.removeAttribute('aria-invalid');
			save.setDisabled(false);
		});
		hex.onChange(value => {
			let digits = value.trim().replace(/^#/, '');
			if (digits.length === 3) digits = digits.replace(/./g, '$&$&');
			const valid = /^[a-f0-9]{6}$/i.test(digits);
			hex.inputEl.setAttribute('aria-invalid', String(!valid));
			save.setDisabled(!valid);
			if (valid) picker.setValue('#' + digits);
		});
		hex.inputEl.addEventListener('keydown', event => {
			if (event.key === 'Enter') save.buttonEl.click();
		});
		hex.inputEl.select();
	}

	onClose(): void {
		this.plugin.openIconPickers.delete(this);
	}
}
