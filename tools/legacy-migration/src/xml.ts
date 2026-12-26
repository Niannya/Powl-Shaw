/**
 * fast-xml-parser `preserveOrder` 轻量包装：保留文档顺序，便于按 OOXML 结构取段。
 */
import { XMLParser } from "fast-xml-parser";

export type XmlNode = Record<string, unknown>;

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  trimValues: false,
  processEntities: true,
  allowBooleanAttributes: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

export interface ParsedXml {
  readonly nodes: readonly XmlNode[];
}

export function parseOrderedXml(xml: string): ParsedXml {
  const parsed: unknown = parser.parse(xml);
  if (!Array.isArray(parsed)) return { nodes: [] };
  return { nodes: parsed as XmlNode[] };
}

export function nodeName(node: XmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (key === "#text" || key === "#cdata" || key.startsWith(":")) continue;
    return key;
  }
  return null;
}

export function nodeChildren(node: XmlNode): XmlNode[] {
  const name = nodeName(node);
  if (name === null) return [];
  const value = node[name];
  if (!Array.isArray(value)) return [];
  return value as XmlNode[];
}

export function nodeAttr(node: XmlNode, attr: string): string | null {
  const meta = node[":@"];
  if (typeof meta !== "object" || meta === null) return null;
  const record = meta as Record<string, unknown>;
  const value = record[`@${attr}`];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

export function nodeText(node: XmlNode): string {
  const name = nodeName(node);
  let out = "";
  if (name === null) {
    const text = node["#text"] ?? node["#cdata"];
    return typeof text === "string" ? text : "";
  }
  for (const child of nodeChildren(node)) {
    out += nodeText(child);
  }
  return out;
}

export function findAll(nodes: readonly XmlNode[], name: string): XmlNode[] {
  const found: XmlNode[] = [];
  const visit = (list: readonly XmlNode[]): void => {
    for (const node of list) {
      if (nodeName(node) === name) found.push(node);
      visit(nodeChildren(node));
    }
  };
  visit(nodes);
  return found;
}

export function childNamed(node: XmlNode, name: string): XmlNode | null {
  for (const child of nodeChildren(node)) {
    if (nodeName(child) === name) return child;
  }
  return null;
}

export function attrFromPath(node: XmlNode, path: readonly string[], attr: string): string | null {
  let current: XmlNode | null = node;
  for (const segment of path) {
    if (current === null) return null;
    current = childNamed(current, segment);
  }
  return current === null ? null : nodeAttr(current, attr);
}
