import type {
  AudioRendition,
  MediaSegment,
  MediaVariant,
  ParsedManifest,
} from '@unfoxy/shared';
import { formatQualityLabel } from './consolidation.js';
import { resolveUrl } from './url.js';

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}

function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of raw.matchAll(attrRegex)) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? '';
    if (key) {
      attrs[key] = decodeXmlEntities(value);
    }
  }
  return attrs;
}

/**
 * Minimal pure-TS XML parser so DASH `.mpd` manifests parse identically in plain
 * Node and browser environments without requiring `DOMParser`.
 */
function parseXmlTree(xml: string): XmlNode | null {
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  const tokenRegex = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;

  for (const match of cleaned.matchAll(tokenRegex)) {
    const [, isClosing, tagName, rawAttrs = '', isSelfClosing, textChunk] = match;
    if (textChunk !== undefined) {
      const current = stack[stack.length - 1];
      const trimmed = textChunk.trim();
      if (current && trimmed) {
        current.text += trimmed;
      }
      continue;
    }

    if (!tagName) {
      continue;
    }

    if (isClosing === '/') {
      const popped = stack.pop();
      if (popped && stack.length === 0) {
        root = popped;
      }
      continue;
    }

    const node: XmlNode = {
      tag: tagName,
      attrs: parseXmlAttributes(rawAttrs),
      text: '',
      children: [],
    };

    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else if (!root) {
      root = node;
    }

    if (isSelfClosing !== '/') {
      stack.push(node);
    }
  }

  return root;
}

function findChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((child) => child.tag === tag);
}

function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

function parseIsoDuration(raw: string | undefined): number {
  if (!raw) {
    return 0;
  }
  const match =
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      raw.trim(),
    );
  if (!match) {
    return 0;
  }
  const days = Number(match[3] ?? 0);
  const hours = Number(match[4] ?? 0);
  const minutes = Number(match[5] ?? 0);
  const seconds = Number(match[6] ?? 0);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

function applyTemplateTokens(
  template: string,
  repId: string,
  bandwidth: number,
  number?: number,
  time?: number,
): string {
  let out = template
    .replaceAll('$RepresentationID$', repId)
    .replaceAll('$Bandwidth$', String(bandwidth));
  if (number !== undefined) {
    out = out.replaceAll('$Number$', String(number));
  }
  if (time !== undefined) {
    out = out.replaceAll('$Time$', String(time));
  }
  return out;
}

function resolveBaseUrl(currentBase: string, node: XmlNode): string {
  const baseNode = findChild(node, 'BaseURL');
  if (!baseNode || !baseNode.text) {
    return currentBase;
  }
  return resolveUrl(currentBase, baseNode.text);
}

function buildSegmentsFromTemplate(
  templateNode: XmlNode,
  repBaseUrl: string,
  repId: string,
  bandwidth: number,
  presentationDuration: number,
): MediaSegment[] {
  const mediaPattern = templateNode.attrs.media;
  if (!mediaPattern) {
    return [];
  }

  const timescale = Number(templateNode.attrs.timescale ?? 1) || 1;
  const startNumber = Number(templateNode.attrs.startNumber ?? 1) || 1;
  const initPattern = templateNode.attrs.initialization;
  const initSegmentUrl = initPattern
    ? resolveUrl(repBaseUrl, applyTemplateTokens(initPattern, repId, bandwidth))
    : undefined;

  const timeline = findChild(templateNode, 'SegmentTimeline');
  const segments: MediaSegment[] = [];

  if (timeline) {
    let currentTime = 0;
    let currentNumber = startNumber;
    for (const sNode of findChildren(timeline, 'S')) {
      if (sNode.attrs.t !== undefined) {
        currentTime = Number(sNode.attrs.t);
      }
      const d = Number(sNode.attrs.d ?? 0);
      const r = Number(sNode.attrs.r ?? 0);
      if (d <= 0) {
        continue;
      }
      const count = r >= 0 ? r + 1 : 1;
      for (let i = 0; i < count; i++) {
        const segmentPath = applyTemplateTokens(
          mediaPattern,
          repId,
          bandwidth,
          currentNumber,
          currentTime,
        );
        segments.push({
          index: segments.length,
          url: resolveUrl(repBaseUrl, segmentPath),
          duration: d / timescale,
          initSegmentUrl,
        });
        currentTime += d;
        currentNumber += 1;
      }
    }
    return segments;
  }

  const durationUnits = Number(templateNode.attrs.duration ?? 0);
  if (durationUnits > 0 && presentationDuration > 0) {
    const segDuration = durationUnits / timescale;
    const count = Math.ceil(presentationDuration / segDuration);
    for (let i = 0; i < count; i++) {
      const segNumber = startNumber + i;
      const segmentPath = applyTemplateTokens(mediaPattern, repId, bandwidth, segNumber);
      segments.push({
        index: i,
        url: resolveUrl(repBaseUrl, segmentPath),
        duration: segDuration,
        initSegmentUrl,
      });
    }
  }

  return segments;
}

/**
 * Parses a DASH (`.mpd`) XML manifest into video variants, audio renditions,
 * and resolved segment URLs for the highest-bandwidth video representation.
 */
export function parseDashManifest(xml: string, baseUrl: string): ParsedManifest {
  const root = parseXmlTree(xml);
  if (!root || root.tag !== 'MPD') {
    return {
      protocol: 'dash',
      kind: 'mpd',
      baseUrl,
      isLive: false,
      totalDuration: 0,
      variants: [],
      audioRenditions: [],
      segments: [],
    };
  }

  const isLive = root.attrs.type === 'dynamic';
  const totalDuration = parseIsoDuration(root.attrs.mediaPresentationDuration);
  const mpdBase = resolveBaseUrl(baseUrl, root);

  const variants: MediaVariant[] = [];
  const audioRenditions: AudioRendition[] = [];
  let bestVideoBandwidth = -1;
  let bestVideoSegments: MediaSegment[] = [];

  for (const period of findChildren(root, 'Period')) {
    const periodBase = resolveBaseUrl(mpdBase, period);

    for (const adaptationSet of findChildren(period, 'AdaptationSet')) {
      const adaptBase = resolveBaseUrl(periodBase, adaptationSet);
      const mimeType = adaptationSet.attrs.mimeType ?? '';
      const contentType = adaptationSet.attrs.contentType ?? '';
      const isAudio =
        contentType === 'audio' || mimeType.startsWith('audio/');
      const isVideo =
        contentType === 'video' || mimeType.startsWith('video/') || !isAudio;
      const adaptTemplate = findChild(adaptationSet, 'SegmentTemplate');

      for (const rep of findChildren(adaptationSet, 'Representation')) {
        const repBase = resolveBaseUrl(adaptBase, rep);
        const repId = rep.attrs.id ?? `rep-${variants.length}`;
        const bandwidth = Number(rep.attrs.bandwidth ?? 0) || 0;
        const codecs = rep.attrs.codecs ?? adaptationSet.attrs.codecs;

        if (isAudio) {
          audioRenditions.push({
            groupId: adaptationSet.attrs.id ?? 'audio',
            name: adaptationSet.attrs.lang ?? repId,
            language: adaptationSet.attrs.lang,
            url: repBase,
            isDefault: audioRenditions.length === 0,
            codecs,
          });
          continue;
        }

        if (!isVideo) {
          continue;
        }

        const width = Number(rep.attrs.width ?? adaptationSet.attrs.width ?? 0);
        const height = Number(rep.attrs.height ?? adaptationSet.attrs.height ?? 0);
        const resolution = width > 0 && height > 0 ? { width, height } : undefined;
        const frameRateRaw = rep.attrs.frameRate ?? adaptationSet.attrs.frameRate;
        const frameRate = frameRateRaw !== undefined ? Number(frameRateRaw) : undefined;

        variants.push({
          id: repId,
          url: repBase,
          bandwidth,
          resolution,
          codecs,
          frameRate: frameRate !== undefined && Number.isFinite(frameRate) ? frameRate : undefined,
          label: formatQualityLabel(resolution, bandwidth),
        });

        const templateNode = findChild(rep, 'SegmentTemplate') ?? adaptTemplate;
        let repSegments: MediaSegment[] = [];
        if (templateNode) {
          repSegments = buildSegmentsFromTemplate(
            templateNode,
            repBase,
            repId,
            bandwidth,
            totalDuration,
          );
        } else {
          const segmentList = findChild(rep, 'SegmentList');
          if (segmentList) {
            const initNode = findChild(segmentList, 'Initialization');
            const initUrl = initNode?.attrs.sourceURL
              ? resolveUrl(repBase, initNode.attrs.sourceURL)
              : undefined;
            const listDuration = Number(segmentList.attrs.duration ?? 0);
            const listTimescale = Number(segmentList.attrs.timescale ?? 1) || 1;
            const segDur = listDuration > 0 ? listDuration / listTimescale : 0;

            repSegments = findChildren(segmentList, 'SegmentURL')
              .map((seg, idx) => ({
                index: idx,
                url: resolveUrl(repBase, seg.attrs.media ?? ''),
                duration: segDur,
                initSegmentUrl: initUrl,
              }))
              .filter((seg) => seg.url.length > 0);
          }
        }

        if (bandwidth >= bestVideoBandwidth && repSegments.length > 0) {
          bestVideoBandwidth = bandwidth;
          bestVideoSegments = repSegments;
        }
      }
    }
  }

  variants.sort((a, b) => b.bandwidth - a.bandwidth);

  return {
    protocol: 'dash',
    kind: 'mpd',
    baseUrl,
    isLive,
    totalDuration,
    variants,
    audioRenditions,
    segments: bestVideoSegments,
  };
}
