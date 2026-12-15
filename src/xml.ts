import { isSpace } from "./text.js";

/**
 * A tiny, dependency-free, non-validating XML reader for AIXM payloads.
 *
 * Security properties: DOCTYPE declarations are rejected (no external
 * entities, no entity expansion), only the five predefined entities and
 * numeric character references are decoded, depth and element count are
 * capped, and every scan jumps forward past what it consumed, so parsing
 * is linear in the input length.
 */

export interface XmlElement {
  /** Qualified name, e.g. `event:NOTAM`. */
  name: string;
  /** Local name without prefix, e.g. `NOTAM`. */
  local: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  /** Concatenated direct text content (entities decoded, CDATA included). */
  text: string;
  parent: XmlElement | null;
}

export interface XmlOptions {
  maxDepth?: number;
  maxElements?: number;
  maxLength?: number;
}

export class XmlParseError extends Error {
  override readonly name = "XmlParseError";
}

const NAMED: Readonly<Record<string, string>> = Object.freeze({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" });

/** Longest entity body we look at after `&` (`#x10FFFF` is 8 characters). */
const MAX_ENTITY_LOOKAHEAD = 16;

function isHexDigit(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

/** Decodes a complete numeric character reference body (`#65`, `#x41`); null when malformed. */
function numericReference(body: string): string | null {
  const hex = body.charAt(1) === "x";
  const digits = body.slice(hex ? 2 : 1);
  if (digits.length === 0 || digits.length > (hex ? 6 : 7)) return null;
  for (let k = 0; k < digits.length; k++) {
    const c = digits.charCodeAt(k);
    if (hex ? !isHexDigit(c) : !(c >= 48 && c <= 57)) return null;
  }
  const num = Number.parseInt(digits, hex ? 16 : 10);
  if (!(num > 0 && num <= 0x10ffff) || (num >= 0xd800 && num <= 0xdfff)) return null;
  return String.fromCodePoint(num);
}

/**
 * Decodes predefined and numeric entities in one pass. The `;` lookahead is
 * bounded to {@link MAX_ENTITY_LOOKAHEAD} characters, so the scan is linear
 * even for `&&&&...` floods. Unknown or malformed references stay literal.
 */
export function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  let out = "";
  let i = 0;
  while (i < s.length) {
    const amp = s.indexOf("&", i);
    if (amp < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, amp);
    let semi = -1;
    const limit = Math.min(s.length, amp + 1 + MAX_ENTITY_LOOKAHEAD);
    for (let k = amp + 1; k < limit; k++) {
      const c = s.charCodeAt(k);
      if (c === 59 /* ; */) {
        semi = k;
        break;
      }
      if (c === 38 /* & */ || c === 60 /* < */) break;
    }
    if (semi < 0) {
      out += "&";
      i = amp + 1;
      continue;
    }
    const body = s.slice(amp + 1, semi);
    let rep: string | null = null;
    if (body.charAt(0) === "#") rep = numericReference(body);
    else if (Object.hasOwn(NAMED, body)) rep = NAMED[body] ?? null;
    if (rep === null) {
      out += "&";
      i = amp + 1;
    } else {
      out += rep;
      i = semi + 1;
    }
  }
  return out;
}

function isNameChar(c: number): boolean {
  return !(isSpace(c) || c === 62 || c === 47 || c === 61 || c === 60 || c === 34 || c === 39);
}

function makeElement(name: string, parent: XmlElement | null): XmlElement {
  const colon = name.indexOf(":");
  // Null-prototype map: attribute names such as `__proto__` stay plain keys.
  const attributes = Object.create(null) as Record<string, string>;
  return { name, local: colon >= 0 ? name.slice(colon + 1) : name, attributes, children: [], text: "", parent };
}

/** Parses an XML document into a lightweight element tree. */
export function parseXml(xml: string, options: XmlOptions = {}): XmlElement {
  const maxDepth = options.maxDepth ?? 256;
  const maxElements = options.maxElements ?? 500_000;
  const maxLength = options.maxLength ?? 50_000_000;
  if (xml.length > maxLength) throw new XmlParseError(`XML input exceeds ${maxLength} characters`);
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let count = 0;
  let i = 0;
  const n = xml.length;
  const appendText = (t: string): void => {
    const top = stack[stack.length - 1];
    if (top) top.text += t;
  };
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      appendText(decodeEntities(xml.slice(i)));
      break;
    }
    if (lt > i) appendText(decodeEntities(xml.slice(i, lt)));
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw new XmlParseError("Unterminated comment");
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw new XmlParseError("Unterminated CDATA section");
      appendText(xml.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlParseError("Unterminated processing instruction");
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) throw new XmlParseError("DOCTYPE and other declarations are not supported");
    if (xml.charCodeAt(lt + 1) === 47 /* / */) {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) throw new XmlParseError("Unterminated end tag");
      const name = xml.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name) throw new XmlParseError(`Mismatched end tag </${name}>`);
      i = end + 1;
      continue;
    }
    // Start tag.
    let j = lt + 1;
    while (j < n && isNameChar(xml.charCodeAt(j))) j++;
    const name = xml.slice(lt + 1, j);
    if (name.length === 0) throw new XmlParseError(`Invalid tag at offset ${lt}`);
    if (++count > maxElements) throw new XmlParseError(`More than ${maxElements} elements`);
    if (stack.length >= maxDepth) throw new XmlParseError(`Nesting deeper than ${maxDepth}`);
    const parent = stack[stack.length - 1] ?? null;
    const el = makeElement(name, parent);
    let selfClosing = false;
    for (;;) {
      while (j < n && isSpace(xml.charCodeAt(j))) j++;
      if (j >= n) throw new XmlParseError("Unterminated start tag");
      const c = xml.charCodeAt(j);
      if (c === 62 /* > */) {
        j++;
        break;
      }
      if (c === 47 /* / */ && xml.charCodeAt(j + 1) === 62) {
        selfClosing = true;
        j += 2;
        break;
      }
      const aStart = j;
      while (j < n && isNameChar(xml.charCodeAt(j))) j++;
      const aName = xml.slice(aStart, j);
      if (aName.length === 0) throw new XmlParseError(`Invalid attribute at offset ${j}`);
      while (j < n && isSpace(xml.charCodeAt(j))) j++;
      if (xml.charCodeAt(j) !== 61 /* = */) throw new XmlParseError(`Attribute ${aName} has no value`);
      j++;
      while (j < n && isSpace(xml.charCodeAt(j))) j++;
      const quote = xml.charAt(j);
      if (quote !== '"' && quote !== "'") throw new XmlParseError(`Attribute ${aName} value is not quoted`);
      const vEnd = xml.indexOf(quote, j + 1);
      if (vEnd < 0) throw new XmlParseError(`Unterminated attribute ${aName}`);
      if (Object.hasOwn(el.attributes, aName)) throw new XmlParseError(`Duplicate attribute ${aName}`);
      el.attributes[aName] = decodeEntities(xml.slice(j + 1, vEnd));
      j = vEnd + 1;
    }
    if (parent) parent.children.push(el);
    else if (root) throw new XmlParseError("Multiple root elements");
    else root = el;
    if (!selfClosing) stack.push(el);
    i = j;
  }
  if (stack.length > 0) throw new XmlParseError(`Unclosed element <${stack[stack.length - 1]?.name ?? ""}>`);
  if (!root) throw new XmlParseError("No root element");
  return root;
}

/** Depth-first search for descendants (including `el`) with the given local name. Iterative. */
export function findAll(el: XmlElement, local: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack: XmlElement[] = [el];
  while (stack.length > 0) {
    const cur = stack.pop() as XmlElement;
    if (cur.local === local) out.push(cur);
    for (let k = cur.children.length - 1; k >= 0; k--) {
      const c = cur.children[k];
      if (c) stack.push(c);
    }
  }
  return out;
}

export function findFirst(el: XmlElement, local: string): XmlElement | null {
  const stack: XmlElement[] = [el];
  while (stack.length > 0) {
    const cur = stack.pop() as XmlElement;
    if (cur.local === local) return cur;
    for (let k = cur.children.length - 1; k >= 0; k--) {
      const c = cur.children[k];
      if (c) stack.push(c);
    }
  }
  return null;
}

/** Trimmed text of the first direct child with the given local name. */
export function childText(el: XmlElement, local: string): string | null {
  for (const c of el.children) if (c.local === local) return c.text.trim();
  return null;
}

/** Looks up an attribute by local name (ignoring the prefix). */
export function attr(el: XmlElement, local: string): string | null {
  for (const [k, v] of Object.entries(el.attributes)) {
    const colon = k.indexOf(":");
    if ((colon >= 0 ? k.slice(colon + 1) : k) === local) return v;
  }
  return null;
}
