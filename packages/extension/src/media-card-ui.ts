import type { MediaCardModel } from './media-card-model.js';

export interface ThumbnailProgressNodes {
  thumbnail: HTMLElement;
  ring: HTMLElement;
  percent: HTMLElement;
}

export function createFallbackThumbnail(): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('class', 'thumb-fallback');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(svgNS, 'rect');
  rect.setAttribute('x', '1.75'); rect.setAttribute('y', '3'); rect.setAttribute('width', '12.5'); rect.setAttribute('height', '10');
  rect.setAttribute('rx', '2'); rect.setAttribute('stroke', 'currentColor'); rect.setAttribute('stroke-width', '1.35');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M6.75 5.85 10.75 8l-4 2.15V5.85Z'); path.setAttribute('fill', 'currentColor');
  svg.append(rect, path);
  return svg;
}

export function createMediaCard(
  model: MediaCardModel,
  enablePreview: (thumbnail: HTMLElement, title: string, url?: string) => void,
): HTMLElement {
  const card = document.createElement('article');
  card.className = 'stream-row';
  const main = document.createElement('div');
  main.className = 'stream-main';
  const thumbnail = document.createElement('div');
  thumbnail.className = 'thumb-wrap';
  if (model.thumbnailUrl) {
    const image = document.createElement('img');
    image.className = 'thumb-img'; image.src = model.thumbnailUrl; image.alt = '';
    image.addEventListener('error', () => image.replaceWith(createFallbackThumbnail()), { once: true });
    thumbnail.appendChild(image);
  } else thumbnail.appendChild(createFallbackThumbnail());
  if (model.durationText) {
    const duration = document.createElement('span');
    duration.className = model.isLive ? 'duration-pill is-live' : 'duration-pill';
    duration.textContent = model.durationText;
    thumbnail.appendChild(duration);
  }
  enablePreview(thumbnail, model.title, model.previewUrl);

  const info = document.createElement('div');
  info.className = 'stream-info';
  const title = document.createElement('p');
  title.className = 'stream-title'; title.textContent = model.title; title.title = model.title;
  info.appendChild(title);
  const meta = document.createElement('div');
  meta.className = 'stream-meta';
  const badge = document.createElement('span');
  badge.className = 'protocol-tag'; badge.textContent = model.badge;
  const summary = document.createElement('span');
  summary.className = 'meta-host'; summary.textContent = model.summary; summary.title = model.sourceUrl;
  meta.append(badge, summary);
  info.appendChild(meta);
  main.append(thumbnail, info);
  card.appendChild(main);
  return card;
}

export function addThumbnailProgress(thumbnail: HTMLElement): Omit<ThumbnailProgressNodes, 'thumbnail'> {
  const indicator = document.createElement('span');
  indicator.className = 'thumb-download-progress';
  indicator.setAttribute('aria-hidden', 'true');
  const ring = document.createElement('span'); ring.className = 'thumb-download-ring';
  const percent = document.createElement('span'); percent.className = 'thumb-download-percent';
  indicator.append(ring, percent);
  thumbnail.appendChild(indicator);
  thumbnail.classList.add('has-download-progress');
  return { ring, percent };
}

export function updateThumbnailProgress(nodes: ThumbnailProgressNodes, percent?: number): void {
  nodes.thumbnail.classList.add('is-downloading');
  const value = percent === undefined ? undefined : Math.max(0, Math.min(100, Math.round(percent)));
  nodes.thumbnail.classList.toggle('is-indeterminate', value === undefined);
  nodes.ring.style.setProperty('--download-progress', value === undefined ? '25%' : `${value}%`);
  nodes.percent.textContent = value === undefined ? '' : `${value}%`;
  nodes.thumbnail.setAttribute('aria-label', value === undefined ? 'Download in progress' : `Download ${value}% complete`);
}

export function clearThumbnailProgress(nodes: ThumbnailProgressNodes): void {
  nodes.thumbnail.classList.remove('is-downloading', 'is-indeterminate', 'has-download-progress');
  nodes.thumbnail.querySelector('.thumb-download-progress')?.remove();
}
