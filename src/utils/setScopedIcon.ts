import { getIcon } from 'obsidian';

/**
 * Inline SVG stylesheets apply to the whole window. Resolve their static rules
 * on the detached icon before inserting it, including rules for the SVG itself.
 */
export function setScopedIcon(container: HTMLElement, id: string): void {
	const svg = getIcon(id);
	if (!svg) {
		container.empty();
		return;
	}

	for (const style of svg.querySelectorAll('style')) {
		style.remove();
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(style.textContent ?? '');
		for (const rule of sheet.cssRules) {
			if (!(rule instanceof CSSStyleRule)) continue;
			const targets = Array.from(svg.querySelectorAll<SVGElement>(rule.selectorText));
			if (svg.matches(rule.selectorText)) targets.unshift(svg);
			for (const target of targets) {
				if (!target.style) continue; // SVG metadata may include non-visual XML nodes.
				for (const property of rule.style) {
					const priority = rule.style.getPropertyPriority(property);
					if (!priority && target.style.getPropertyPriority(property)) continue;
					target.style.setProperty(property, rule.style.getPropertyValue(property), priority);
				}
			}
		}
	}
	container.replaceChildren(svg);
}
