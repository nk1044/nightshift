// Tiny mustache-style renderer for templates/morning-report.md and prompts/fixer-task.md.
//   {{name}}                    value (looked up in the current item, then the parents)
//   {{#name}} ... {{/name}}     repeats for each item of an array, once for a truthy value, never for an empty one
// A line holding only a section tag is dropped. Substituted values are never re-parsed.
// A variable that is missing from the data is an error, so a typo cannot silently produce an empty report.

export type TemplateData = Readonly<Record<string, unknown>>;

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateError";
  }
}

const SECTION_LINE = /^\{\{[#/][A-Za-z]\w*\}\}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function lookup(ctx: TemplateData, name: string): { found: boolean; value: unknown } {
  return Object.hasOwn(ctx, name) ? { found: true, value: ctx[name] } : { found: false, value: undefined };
}

function substitute(text: string, ctx: TemplateData): string {
  let out = "";
  let i = 0;
  for (;;) {
    const open = text.indexOf("{{", i);
    if (open === -1) return out + text.slice(i);
    const close = text.indexOf("}}", open + 2);
    if (close === -1) throw new TemplateError("unterminated '{{'");
    const name = text.slice(open + 2, close).trim();
    const { found, value } = lookup(ctx, name);
    if (!found) throw new TemplateError(`unknown template variable '${name}'`);
    out += text.slice(i, open) + (value === undefined || value === null ? "" : String(value));
    i = close + 2;
  }
}

interface Section {
  name: string;
  /** Index of the opening `{{#`. */
  open: number;
  bodyStart: number;
  bodyEnd: number;
  /** Index just after the closing tag. */
  end: number;
}

function findSection(tpl: string, open: number): Section {
  const nameEnd = tpl.indexOf("}}", open);
  if (nameEnd === -1) throw new TemplateError("unterminated section tag");
  const name = tpl.slice(open + 3, nameEnd).trim();
  const closeTag = `{{/${name}}}`;
  const close = tpl.indexOf(closeTag, nameEnd + 2);
  if (close === -1) throw new TemplateError(`section '${name}' is never closed`);
  return { name, open, bodyStart: nameEnd + 2, bodyEnd: close, end: close + closeTag.length };
}

function sectionItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

function renderBlock(tpl: string, ctx: TemplateData): string {
  let out = "";
  let i = 0;
  for (;;) {
    const open = tpl.indexOf("{{#", i);
    if (open === -1) return out + substitute(tpl.slice(i), ctx);
    const section = findSection(tpl, open);
    out += substitute(tpl.slice(i, open), ctx);

    const { found, value } = lookup(ctx, section.name);
    if (!found) throw new TemplateError(`unknown template section '${section.name}'`);
    const body = tpl.slice(section.bodyStart, section.bodyEnd);
    for (const item of sectionItems(value)) out += renderBlock(body, isRecord(item) ? { ...ctx, ...item } : ctx);
    i = section.end;
  }
}

export function renderTemplate(template: string, data: TemplateData): string {
  return renderBlock(dropStandaloneTagNewlines(template), data);
}

/** Joins each standalone section-tag line with the following line, so the tag leaves no blank line behind. */
function dropStandaloneTagNewlines(template: string): string {
  const marker = "\u0000";
  return template
    .split("\n")
    .map((line) => (SECTION_LINE.test(line.trim()) ? line.trim() + marker : line))
    .join("\n")
    .replaceAll(`${marker}\n`, "")
    .replaceAll(marker, "");
}
