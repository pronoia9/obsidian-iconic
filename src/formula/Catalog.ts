export type FormulaPage = 'file' | 'folder';
export type FormulaValue = string | number | boolean | RegExp | null | readonly string[];

export interface FormulaHelp {
	name: string;
	signature: string;
	description: string;
	example: string;
	insert: string;
}

export type ResultType = 'text' | 'number' | 'boolean' | 'regex' | 'property' | 'null';
type ArgumentType = 'text' | 'regex' | 'text or list';

interface Definition extends FormulaHelp {
	result: ResultType;
	args?: ArgumentType[];
	apply?: (...args: FormulaValue[]) => FormulaValue;
}

function field(name: string, result: ResultType, description: string, example: string): Definition {
	return { name, signature: name, description, result, insert: name, example };
}

function fn(
	signature: string, args: ArgumentType[], result: ResultType,
	description: string, example: string, insert = example, apply?: Definition['apply'],
): Definition {
	return { name: signature.slice(0, signature.indexOf('(')), signature, args, result, description, insert, example, apply };
}

// The parser, autocomplete and function browser all use these same definitions.
// Names without a local implementation are resolved by the read-only vault context.
const common = [
	fn('contains(value, part)', ['text or list', 'text'], 'boolean',
		'Find text within text or an exact item in a list. Case-sensitive.',
		'contains(read("README.md"), "Draft")', undefined,
		(value, part) => (value as string | readonly string[]).includes(part as string)),
	fn('matches(text, /pattern/)', ['text', 'regex'], 'boolean',
		'Test a regular expression (regex). Use i for case-insensitive, m for line anchors, s for dot-all and u for Unicode.',
		'matches(read("README.md"), /^# Draft/im)'),
	fn('startsWith(text, prefix)', ['text', 'text'], 'boolean',
		'Check the beginning of text. Case-sensitive.', 'startsWith(folder.path, "Projects/")', undefined,
		(value, part) => (value as string).startsWith(part as string)),
	fn('endsWith(text, suffix)', ['text', 'text'], 'boolean',
		'Check the end of text. Case-sensitive.', 'endsWith(folder.name, "Archive")', undefined,
		(value, part) => (value as string).endsWith(part as string)),
	fn('lower(text)', ['text'], 'text',
		'Convert text to lowercase.', 'lower(folder.name) == "archive"', 'lower(folder.name)',
		value => (value as string).toLowerCase()),
	fn('upper(text)', ['text'], 'text',
		'Convert text to uppercase.', 'upper(folder.name) == "DRAFTS"', 'upper(folder.name)',
		value => (value as string).toUpperCase()),
	fn('read(path)', ['text'], 'text',
		'Read a text file up to 2 MiB in this folder or a file’s parent. Use ../ to go up or / for the vault root. A missing or unsupported file fails the formula.',
		'contains(read("README.md"), "Draft")', 'read("README.md")'),
	fn('exists(path)', ['text'], 'boolean',
		'Check whether a file or folder exists. Use a relative path or start at the vault root with /.',
		'exists("README.md") && contains(read("README.md"), "Draft")', 'exists("README.md")'),
	fn('property(path, key)', ['text', 'text'], 'property',
		'Get a frontmatter property from a specific note. A missing key returns null. Use contains for lists.',
		'property("README.md", "status") == "complete"', 'property("README.md", "status")'),
	field('folder.name', 'text', 'Name of this folder or the current file’s parent.', 'folder.name == "Projects"'),
	field('folder.path', 'text', 'Vault path of this folder or the current file’s parent.', 'folder.path == "Projects/Active"'),
	field('folder.files.length', 'number', 'Number of files directly in the folder.', 'folder.files.length === 0'),
	field('folder.folders.length', 'number', 'Number of immediate subfolders.', 'folder.folders.length > 0'),
	fn('folder.hasFile(path)', ['text'], 'boolean',
		'Check for a file in this folder or the current file’s parent.', 'folder.hasFile("README.md")'),
];

const fileOnly = [
	field('file.name', 'text', 'Filename without the last extension.', 'startsWith(file.name, "Chapter")'),
	field('file.filename', 'text', 'Filename including the extension.', 'file.filename == "README.md"'),
	field('file.path', 'text', 'Full file path from the vault root.', 'startsWith(file.path, "Projects/")'),
	field('file.extension', 'text', 'File extension without the leading dot.', 'file.extension === "pdf"'),
	field('file.size', 'number', 'File size in bytes.', 'file.extension === "pdf" && file.size > 5000000'),
	field('file.text', 'text', 'Contents of this text file, up to 2 MiB. Unsupported files fail the formula.',
		'file.extension == "md" && contains(file.text, "Draft")'),
	field('file.parent.name', 'text', 'Name of the file’s containing folder.', 'file.parent.name == "Archives"'),
	field('file.parent.path', 'text', 'Path of the file’s containing folder.', 'file.parent.path == "Projects/Active"'),
	fn('property(key)', ['text'], 'property',
		'Get a frontmatter property from the current note. A missing key returns null. Use contains for lists.',
		'property("status") == "complete"', 'property("status")'),
];

function operator(name: string, description: string, example: string): FormulaHelp {
	return { name, signature: name === '!' ? '!condition' : `a ${name} b`, description, example, insert: name };
}

const operators = [
	operator('&&', 'Both conditions must be true. The second runs only if the first passes.',
		'exists("README.md") && contains(read("README.md"), "Draft")'),
	operator('||', 'Either condition can pass. Group conditions in parentheses to set the order.',
		'folder.name == "Drafts" || folder.name == "Notes"'),
	operator('!', 'Reverse a true or false result.', '!folder.hasFile("README.md")'),
	operator('==', 'Equal in type and value. Text is case-sensitive.', 'folder.name == "Notes"'),
	operator('!=', 'Different in type or value.', 'folder.name != "Notes"'),
	operator('===', 'Same as ==. Values retain their types.', 'folder.files.length === 0'),
	operator('!==', 'Same as !=. Values retain their types.', 'folder.files.length !== 0'),
	operator('>', 'Greater than. Compare two numbers or two texts.', 'folder.files.length > 1'),
	operator('<', 'Less than. Compare two numbers or two texts.', 'folder.files.length < 5'),
	operator('>=', 'Greater than or equal to.', 'folder.files.length >= 2'),
	operator('<=', 'Less than or equal to.', 'folder.files.length <= 10'),
];

const files = [...fileOnly, ...common];
export function definitions(page: FormulaPage): readonly Definition[] {
	return page === 'file' ? files : common;
}

export function formulaHelp(page: FormulaPage): FormulaHelp[] {
	return [...definitions(page), ...operators];
}
