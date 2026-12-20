import { definitions, type FormulaPage, type FormulaValue, type ResultType } from './Catalog.js';

export { formulaHelp, type FormulaHelp, type FormulaPage, type FormulaValue } from './Catalog.js';

export interface FormulaContext {
	resolve(name: string, args: readonly FormulaValue[]): FormulaValue;
}

interface Expression {
	type: ResultType;
	run: (context: FormulaContext) => FormulaValue;
}

interface Token {
	text: string;
	position: number;
}

function error(token: Token, message: string): never {
	throw new Error(`${message} (position ${token.position})`);
}

// Dotted names are single tokens. The parser never looks up members on JavaScript objects.
function tokenize(source: string): Token[] {
	if (source.length > 4096) throw new Error('Formula length limit is 4,096 characters.');
	const simple = /[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*|-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[!=]==?|[<>]=?|&&|\|\||[!(),]/y;
	const quoted = /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/y;
	const pattern = /\/(?:\\.|[^\\/\[\r\n]|\[(?:\\.|[^\\\]\r\n])*\])*\/[a-zA-Z]*/y;
	const tokens: Token[] = [];
	for (let i = 0; i < source.length;) {
		const ch = source[i]!;
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		const lexer = ch === '/' ? pattern : ch === '"' || ch === "'" ? quoted : simple;
		lexer.lastIndex = i;
		const text = lexer.exec(source)?.[0];
		if (!text) {
			const reason = lexer === pattern ? 'Unclosed regex' : lexer === quoted ? 'Unclosed string' :
				ch === '=' ? 'Use == to compare values' : `Unexpected character “${ch}”`;
			throw new Error(`${reason} (position ${i + 1})`);
		}
		tokens.push({ text, position: i + 1 });
		if (tokens.length > 256) throw new Error('Simplify the formula to 256 tokens or fewer.');
		i = lexer.lastIndex;
	}
	tokens.push({ text: '', position: source.length + 1 });
	return tokens;
}

function parseString(token: Token): string {
	// Normalize single quotes so JSON can decode escapes in either string style.
	const body = token.text.slice(1, -1).replace(/\\.|"/g, part =>
		part === "\\'" ? "'" : part === '"' ? '\\"' : part);
	try {
		return JSON.parse('"' + body + '"');
	} catch {
		error(token, 'Invalid escape in text. Use \\\\ for a literal backslash');
	}
}

function parseRegex(token: Token): RegExp {
	const end = token.text.lastIndexOf('/');
	const source = token.text.slice(1, end);
	const flags = token.text.slice(end + 1);
	if (!/^[imsu]*$/.test(flags)) error(token, 'Supported regex flags are i, m, s and u');
	if (source.length > 256) error(token, 'Regex length must be 256 characters or fewer');

	// Compile syntax here for immediate feedback. VaultFormulas runs the actual
	// match in a worker with a deadline, even for ordinary filename matches.
	try {
		return new RegExp(source, flags);
	} catch {
		error(token, 'Invalid regex pattern or flags');
	}
}

function literal(type: ResultType, value: FormulaValue): Expression {
	return { type, run: () => value };
}

function predicate(expr: Expression, token: Token): (context: FormulaContext) => boolean {
	if (expr.type !== 'boolean' && expr.type !== 'property') {
		error(token, `Expected true or false, got ${expr.type}. Add a comparison`);
	}
	return context => {
		const value = expr.run(context);
		if (typeof value !== 'boolean') error(token, 'Compare this property to get true or false');
		return value;
	};
}

function reference(page: FormulaPage, token: Token, args?: Expression[]): Expression {
	const candidates = definitions(page).filter(entry => entry.name === token.text);
	if (!candidates.length) {
		if (page === 'folder' && token.text.startsWith('file.')) error(token, 'Use file fields in file rules only');
		error(token, `Unknown name “${token.text}”`);
	}
	const entry = candidates.find(item => item.args?.length === args?.length);
	if (!entry) error(token, 'Expected ' + candidates.map(item => item.signature).join(' or '));
	if (!args) return { type: entry.result, run: ctx => ctx.resolve(entry.name, []) };

	const readers = args.map((arg, index) => {
		const expected = entry.args![index]!;
		const fail = () => error(token, `Argument ${index + 1} of ${entry.name} must be ${expected}`);
		if (arg.type !== 'property') {
			if (arg.type !== expected && !(arg.type === 'text' && expected === 'text or list')) fail();
			return arg.run;
		}
		if (expected === 'regex') fail();
		return (ctx: FormulaContext) => {
			const value = arg.run(ctx);
			if (expected === 'text or list' && Array.isArray(value)) return value;
			if (typeof value !== 'string') fail();
			return value;
		};
	});
	return {
		type: entry.result,
		run: ctx => {
			const values = readers.map(read => read(ctx));
			return entry.apply ? entry.apply(...values) : ctx.resolve(entry.name, values);
		},
	};
}

const precedence = new Map([
	['||', 1], ['&&', 2], ['==', 3], ['===', 3], ['!=', 3], ['!==', 3],
	['<', 4], ['>', 4], ['<=', 4], ['>=', 4],
]);

function binary(token: Token, left: Expression, right: Expression): Expression {
	const op = token.text;
	if (op === '&&' || op === '||') {
		const a = predicate(left, token);
		const b = predicate(right, token);
		// Short-circuit before a guarded lookup such as exists(path) && read(...).
		return { type: 'boolean', run: op === '&&' ? ctx => a(ctx) && b(ctx) : ctx => a(ctx) || b(ctx) };
	}
	if (left.type === 'regex' || right.type === 'regex') error(token, 'Use matches() to test a regex');
	if (op === '==' || op === '===' || op === '!=' || op === '!==') {
		const equal = (ctx: FormulaContext) => left.run(ctx) === right.run(ctx);
		return { type: 'boolean', run: op[0] === '=' ? equal : ctx => !equal(ctx) };
	}

	const fail = () => error(token, 'Compare two numbers or two texts');
	for (const arg of [left, right]) {
		if (arg.type !== 'number' && arg.type !== 'text' && arg.type !== 'property') fail();
	}
	if (left.type !== 'property' && right.type !== 'property' && left.type !== right.type) fail();
	return {
		type: 'boolean',
		run: ctx => {
			const a = left.run(ctx);
			const b = right.run(ctx);
			if (!(typeof a === 'number' && typeof b === 'number' || typeof a === 'string' && typeof b === 'string')) return fail();
			switch (op) {
				case '<': return a < b;
				case '>': return a > b;
				case '<=': return a <= b;
				default: return a >= b;
			}
		},
	};
}

/** Compile once per expression, then apply the same read-only test to each candidate. */
export function compileFormula(source: string, page: FormulaPage): (context: FormulaContext) => boolean {
	const tokens = tokenize(source);
	let cursor = 0;
	const peek = () => tokens[cursor]!;
	function take(text: string): boolean {
		if (peek().text !== text) return false;
		cursor++;
		return true;
	}

	function term(depth: number): Expression {
		if (depth > 32) error(peek(), 'Formula nesting limit is 32');
		const token = tokens[cursor++]!;
		const text = token.text;
		switch (text) {
			case '(': {
				const grouped = parse(depth + 1);
				if (!take(')')) error(peek(), 'Expected a closing parenthesis');
				return grouped;
			}
			case '!': {
				const test = predicate(term(depth + 1), token);
				return { type: 'boolean', run: ctx => !test(ctx) };
			}
			case 'true': case 'false': return literal('boolean', text === 'true');
			case 'null': return literal('null', null);
		}
		if (text[0] === '"' || text[0] === "'") return literal('text', parseString(token));
		if (text[0] === '/') return literal('regex', parseRegex(token));
		if (/^[-.\d]/.test(text)) {
			const value = Number(text);
			if (!Number.isFinite(value)) error(token, 'Number is too large');
			return literal('number', value);
		}
		if (!/^[a-zA-Z_]/.test(text)) error(token, 'Expected a value, function or condition');
		if (!take('(')) return reference(page, token);
		const args: Expression[] = [];
		if (!take(')')) {
			do {
				args.push(parse(depth + 1));
			} while (take(','));
			if (!take(')')) error(peek(), 'Expected a comma or closing parenthesis');
		}
		return reference(page, token, args);
	}

	function parse(depth: number, minimum = 1): Expression {
		let left = term(depth);
		while ((precedence.get(peek().text) ?? 0) >= minimum) {
			const op = tokens[cursor++]!;
			const right = parse(depth + 1, precedence.get(op.text)! + 1);
			left = binary(op, left, right);
		}
		return left;
	}

	const expression = parse(0);
	if (peek().text) error(peek(), `Unexpected “${peek().text}”`);
	return predicate(expression, tokens[0]!);
}
