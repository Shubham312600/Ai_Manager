import type { ApkLayoutNode, ApkResourceEntry } from '../types/workstation';

export interface ParsedLayoutResult {
  rootNode: ApkLayoutNode | null;
  error: string | null;
  nodeCount: number;
}

export interface XmlLineDiffItem {
  kind: 'same' | 'added' | 'removed';
  lineNumberOld: number | null;
  lineNumberNew: number | null;
  text: string;
}

export function unescapeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Converts Android color formats (#RGB, #ARGB, #RRGGBB, #AARRGGBB, or CSS named colors)
 * into valid CSS colors so live-edited android:background / android:textColor render accurately.
 */
export function formatAndroidColor(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Reject resource references that weren't resolved to colors
  if (trimmed.startsWith('@') || trimmed.startsWith('?')) return undefined;

  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    // Android uses #AARRGGBB; CSS uses #RRGGBBAA
    const aa = trimmed.slice(1, 3);
    const rrggbb = trimmed.slice(3, 9);
    return `#${rrggbb}${aa}`;
  }
  if (/^#[0-9a-fA-F]{4}$/.test(trimmed)) {
    // Android #ARGB -> CSS #RGBA
    const a = trimmed[1];
    const rgb = trimmed.slice(2, 5);
    return `#${rgb}${a}`;
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-zA-Z]{3,20}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return undefined;
}

/**
 * Resolves @string/name, @color/name, or @0x7f... references using ARSC entries + live overrides.
 */
export function resolveApkResourceValue(
  rawValue: string | null | undefined,
  resources: ApkResourceEntry[] = [],
  resourceOverrides: Record<string, string> = {},
): string | null {
  if (rawValue == null) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return rawValue;

  // Format: "@string/app_name (0x7f0e000a)" or "@string/app_name"
  const refMatch = trimmed.match(/^@([a-zA-Z0-9_]+)\/([a-zA-Z0-9_.-]+)(?:\s*\((0x[0-9a-fA-F]{8})\))?$/);
  if (refMatch) {
    const [, type, name, idHex] = refMatch;
    if (idHex && resourceOverrides[idHex.toLowerCase()] !== undefined) {
      return resourceOverrides[idHex.toLowerCase()];
    }
    const key = `${type}/${name}`;
    if (resourceOverrides[key] !== undefined) {
      return resourceOverrides[key];
    }
    const found = resources.find(
      (r) =>
        (idHex && r.idHex.toLowerCase() === idHex.toLowerCase()) ||
        (r.type === type && r.name === name),
    );
    if (found) {
      return resourceOverrides[found.idHex.toLowerCase()] ?? found.value;
    }
  }

  // Raw hex reference: "@0x7f0e000a"
  const hexMatch = trimmed.match(/^@(0x[0-9a-fA-F]{8})$/);
  if (hexMatch) {
    const hex = hexMatch[1].toLowerCase();
    if (resourceOverrides[hex] !== undefined) return resourceOverrides[hex];
    const found = resources.find((r) => r.idHex.toLowerCase() === hex);
    if (found) return found.value;
  }

  return rawValue;
}

function parseAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attrString)) !== null) {
    attrs[match[1]] = unescapeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

/**
 * Parses Android layout XML into an interactive ApkLayoutNode tree with strict
 * structural validation so syntax errors surface cleanly during live editing.
 */
export function parseAndroidLayoutXml(
  xml: string,
  resources: ApkResourceEntry[] = [],
  resourceOverrides: Record<string, string> = {},
): ParsedLayoutResult {
  const trimmed = xml.trim();
  if (!trimmed) {
    return { rootNode: null, error: 'Layout XML is empty.', nodeCount: 0 };
  }

  // Strip XML comments before tokenizing
  const withoutComments = trimmed.replace(/<!--[\s\S]*?-->/g, '');
  const tokenRegex = /<\/?[a-zA-Z0-9_.:-]+(?:\s+(?:"[^"]*"|'[^']*'|[^<>"'])*?)?\/?>|<\?[\s\S]*?\?>/g;
  const tokens = withoutComments.match(tokenRegex) ?? [];

  if (tokens.length === 0) {
    return { rootNode: null, error: 'No valid XML elements found.', nodeCount: 0 };
  }

  // Check for unclosed angle brackets outside valid tokens
  const stripped = withoutComments.replace(tokenRegex, '').trim();
  if (stripped.includes('<') || stripped.includes('>')) {
    return {
      rootNode: null,
      error: 'Unclosed XML tag or malformed attribute syntax detected.',
      nodeCount: 0,
    };
  }

  let nodeCounter = 0;
  const stack: ApkLayoutNode[] = [];
  let root: ApkLayoutNode | null = null;
  let yCursor = 24;

  for (const token of tokens) {
    if (token.startsWith('<?')) continue;

    if (token.startsWith('</')) {
      const closeMatch = token.match(/^<\/([a-zA-Z0-9_.:-]+)\s*>$/);
      if (!closeMatch) {
        return { rootNode: null, error: `Malformed closing tag: ${token}`, nodeCount: nodeCounter };
      }
      const closeTag = closeMatch[1];
      const openTop = stack.pop();
      if (!openTop) {
        return { rootNode: null, error: `Unexpected closing tag </${closeTag}> with no matching opening tag.`, nodeCount: nodeCounter };
      }
      if (openTop.viewClass !== closeTag) {
        return {
          rootNode: null,
          error: `Mismatched closing tag </${closeTag}>; expected </${openTop.viewClass}>.`,
          nodeCount: nodeCounter,
        };
      }
      continue;
    }

    const selfClosing = token.endsWith('/>');
    const tagMatch = token.match(/^<([a-zA-Z0-9_.:-]+)/);
    if (!tagMatch) continue;
    const viewClass = tagMatch[1];
    const attrSlice = token.slice(tagMatch[0].length, selfClosing ? -2 : -1);
    const attrs = parseAttributes(attrSlice);

    const rawId = attrs['android:id'] ?? null;
    const idHexMatch = rawId?.match(/0x[0-9a-fA-F]{8}/);
    const cleanResName = rawId
      ? rawId.replace(/\s*\(0x[0-9a-fA-F]{8}\)/, '').replace(/^@\+?id\//, '')
      : null;

    const resolvedText = resolveApkResourceValue(attrs['android:text'] ?? null, resources, resourceOverrides);
    const resolvedHint = resolveApkResourceValue(attrs['android:hint'] ?? null, resources, resourceOverrides);
    const resolvedBg = resolveApkResourceValue(attrs['android:background'] ?? null, resources, resourceOverrides) ?? undefined;
    const resolvedTextColor = resolveApkResourceValue(attrs['android:textColor'] ?? null, resources, resourceOverrides) ?? undefined;

    const isContainer = /Layout|ScrollView|CardView|Coordinator|Fragment|Toolbar/i.test(viewClass);
    const height = isContainer ? 460 : viewClass.includes('EditText') ? 48 : viewClass.includes('Button') ? 46 : 36;

    const node: ApkLayoutNode = {
      id: `node_${++nodeCounter}`,
      viewClass,
      resourceId: cleanResName,
      resourceIdHex: idHexMatch ? idHexMatch[0] : null,
      text: resolvedText,
      hint: resolvedHint,
      contentDescription: attrs['android:contentDescription'] ?? null,
      onClick: attrs['android:onClick'] ?? null,
      layoutWidth: attrs['android:layout_width'] ?? 'wrap_content',
      layoutHeight: attrs['android:layout_height'] ?? 'wrap_content',
      orientation: attrs['android:orientation'],
      background: resolvedBg,
      textColor: resolvedTextColor,
      bounds: {
        x: isContainer ? 12 : 20,
        y: isContainer ? 12 : yCursor,
        w: isContainer ? 296 : 280,
        h: height,
      },
      attributes: attrs,
      children: [],
    };
    if (!isContainer) yCursor += height + 14;

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else if (!root) {
      root = node;
    } else {
      return {
        rootNode: null,
        error: `Multiple root elements detected (<${root.viewClass}> and <${viewClass}>). Android layouts must have one root container.`,
        nodeCount: nodeCounter,
      };
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    return {
      rootNode: null,
      error: `Unclosed element <${stack[stack.length - 1].viewClass}>.`,
      nodeCount: nodeCounter,
    };
  }

  if (!root) {
    return { rootNode: null, error: 'Could not locate root view element.', nodeCount: 0 };
  }

  return { rootNode: root, error: null, nodeCount: nodeCounter };
}

/**
 * Updates or inserts an XML attribute on the Nth opening element (1-based, matching `node_${N}`).
 * Preserves surrounding formatting cleanly so live property tweaks keep the code readable.
 */
export function updateNodeAttributeInXml(
  xml: string,
  nodeId: string,
  attrName: string,
  attrValue: string,
): string {
  const numMatch = nodeId.match(/^node_(\d+)$/);
  if (!numMatch) return xml;
  const targetIndex = Number(numMatch[1]);
  if (!Number.isFinite(targetIndex) || targetIndex < 1) return xml;

  const openTagRegex = /<([a-zA-Z0-9_.:-]+)((?:"[^"]*"|'[^']*'|[^<>"'])*?)(\/?)>/g;
  let count = 0;
  return xml.replace(openTagRegex, (fullMatch, tagName: string, rawAttrs: string, selfClose: string) => {
    count += 1;
    if (count !== targetIndex) return fullMatch;

    const escaped = escapeXmlAttr(attrValue);
    const attrPattern = new RegExp(`(${attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*)(?:"[^"]*"|'[^']*')`);

    if (attrValue === '') {
      // Remove attribute if cleared
      const removePattern = new RegExp(`\\s*${attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'g');
      const cleaned = rawAttrs.replace(removePattern, '');
      return `<${tagName}${cleaned}${selfClose}>`;
    }

    if (attrPattern.test(rawAttrs)) {
      const updated = rawAttrs.replace(attrPattern, `$1"${escaped}"`);
      return `<${tagName}${updated}${selfClose}>`;
    }

    // Insert cleanly respecting multi-line vs inline style
    const isMultiline = rawAttrs.includes('\n');
    if (isMultiline) {
      const lines = rawAttrs.split('\n');
      const indentMatch = lines.find((l) => l.trim().length > 0)?.match(/^(\s+)/);
      const indent = indentMatch ? indentMatch[1] : '    ';
      const trimmedEnd = rawAttrs.replace(/\s*$/, '');
      const lastLineIndent = rawAttrs.match(/\n(\s*)$/)?.[1] ?? '  ';
      return `<${tagName}${trimmedEnd}\n${indent}${attrName}="${escaped}"\n${lastLineIndent}${selfClose}>`;
    }
    return `<${tagName}${rawAttrs} ${attrName}="${escaped}"${selfClose}>`;
  });
}

export type QuickWidgetKind = 'Button' | 'TextView' | 'EditText' | 'Switch' | 'CheckBox';

/**
 * Inserts a new Android UI control right before the root closing tag of the layout XML.
 */
export function insertWidgetIntoLayoutXml(xml: string, kind: QuickWidgetKind, indexSeed = 1): string {
  const idSuffix = `${kind.toLowerCase()}_${indexSeed}`;
  let snippet = '';
  switch (kind) {
    case 'Button':
      snippet = [
        '  <Button',
        `    android:id="@+id/btn_${idSuffix}"`,
        `    android:text="New Action ${indexSeed}"`,
        '    android:background="#0891B2"',
        '    android:textColor="#F8FAFC"',
        '    android:layout_width="match_parent"',
        '    android:layout_height="wrap_content"',
        '  >',
        '  </Button>',
      ].join('\n');
      break;
    case 'TextView':
      snippet = [
        '  <TextView',
        `    android:id="@+id/tv_${idSuffix}"`,
        `    android:text="Status Label ${indexSeed}"`,
        '    android:textColor="#E2E8F0"',
        '    android:layout_width="match_parent"',
        '    android:layout_height="wrap_content"',
        '  >',
        '  </TextView>',
      ].join('\n');
      break;
    case 'EditText':
      snippet = [
        '  <EditText',
        `    android:id="@+id/input_${idSuffix}"`,
        `    android:hint="Enter value ${indexSeed}..."`,
        '    android:layout_width="match_parent"',
        '    android:layout_height="wrap_content"',
        '  >',
        '  </EditText>',
      ].join('\n');
      break;
    case 'Switch':
      snippet = [
        '  <Switch',
        `    android:id="@+id/sw_${idSuffix}"`,
        `    android:text="Enable Feature ${indexSeed}"`,
        '    android:checked="true"',
        '    android:layout_width="match_parent"',
        '    android:layout_height="wrap_content"',
        '  >',
        '  </Switch>',
      ].join('\n');
      break;
    case 'CheckBox':
      snippet = [
        '  <CheckBox',
        `    android:id="@+id/chk_${idSuffix}"`,
        `    android:text="Confirm Option ${indexSeed}"`,
        '    android:checked="false"',
        '    android:layout_width="match_parent"',
        '    android:layout_height="wrap_content"',
        '  >',
        '  </CheckBox>',
      ].join('\n');
      break;
  }

  const lastCloseIdx = xml.lastIndexOf('</');
  if (lastCloseIdx === -1) {
    return `${xml}\n${snippet}`;
  }
  const before = xml.slice(0, lastCloseIdx).replace(/\s*$/, '');
  const after = xml.slice(lastCloseIdx);
  return `${before}\n${snippet}\n${after}`;
}

/**
 * Finds the 1-based line number of the Nth opening XML element (`node_N`) so tapping an element
 * in the live preview highlights or reports its exact line in the Layout XML editor.
 */
export function findNodeLineInXml(xml: string, nodeId: string): number | null {
  const numMatch = nodeId.match(/^node_(\d+)$/);
  if (!numMatch) return null;
  const targetIndex = Number(numMatch[1]);
  // Blank out XML comments while preserving newline positions so line numbers stay exact
  const masked = xml.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
  const openTagRegex = /<[a-zA-Z0-9_.:-]+/g;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = openTagRegex.exec(masked)) !== null) {
    count += 1;
    if (count === targetIndex) {
      return masked.slice(0, match.index).split('\n').length;
    }
  }
  return null;
}

/**
 * Computes a clean line-by-line diff between original decoded XML and the user's live edited XML.
 */
export function computeSimpleLineDiff(original: string, edited: string): {
  items: XmlLineDiffItem[];
  added: number;
  removed: number;
} {
  const a = original.split('\n');
  const b = edited.split('\n');
  const m = a.length;
  const n = b.length;

  // Guard for very large files: simple fallback
  if (m * n > 250_000) {
    const items: XmlLineDiffItem[] = [];
    const maxLen = Math.max(m, n);
    let added = 0;
    let removed = 0;
    for (let i = 0; i < maxLen; i++) {
      if (a[i] === b[i]) {
        items.push({ kind: 'same', lineNumberOld: i + 1, lineNumberNew: i + 1, text: b[i] ?? '' });
      } else {
        if (i < m) {
          removed++;
          items.push({ kind: 'removed', lineNumberOld: i + 1, lineNumberNew: null, text: a[i] });
        }
        if (i < n) {
          added++;
          items.push({ kind: 'added', lineNumberOld: null, lineNumberNew: i + 1, text: b[i] });
        }
      }
    }
    return { items, added, removed };
  }

  // LCS table
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const items: XmlLineDiffItem[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      items.push({ kind: 'same', lineNumberOld: i + 1, lineNumberNew: j + 1, text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      removed++;
      items.push({ kind: 'removed', lineNumberOld: i + 1, lineNumberNew: null, text: a[i] });
      i++;
    } else {
      added++;
      items.push({ kind: 'added', lineNumberOld: null, lineNumberNew: j + 1, text: b[j] });
      j++;
    }
  }
  while (i < m) {
    removed++;
    items.push({ kind: 'removed', lineNumberOld: i + 1, lineNumberNew: null, text: a[i] });
    i++;
  }
  while (j < n) {
    added++;
    items.push({ kind: 'added', lineNumberOld: null, lineNumberNew: j + 1, text: b[j] });
    j++;
  }

  return { items, added, removed };
}
