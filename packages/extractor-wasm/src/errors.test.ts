import { describe, expect, it } from 'vitest';
import {
  buildDownloadOptions,
  classifyFailure,
  findPreviewUrl,
  formatLabel,
  formatsForOutput,
  normalizeFormats,
} from './engine.js';

describe('classifyFailure', () => {
  it('identifies authentication and challenge failures from extractor diagnostics', () => {
    expect(classifyFailure(new Error('Sign in to view this private video.')).code)
      .toBe('authentication-required');
    expect(classifyFailure(new Error('The web client only works when logged-in. Use --cookies to provide account credentials.')))
      .toMatchObject({ code: 'authentication-required', retryable: false });
    expect(classifyFailure(new Error('Please verify you are human. PO Token required.')).code)
      .toBe('challenge-required');
    expect(classifyFailure(new Error('dailymotion said: Explicit content.'))).toMatchObject({
      code: 'authentication-required', retryable: false,
      message: 'This video requires an authorized age-verified site session.',
    });
  });

  it('distinguishes a missing bundled JS runtime from a platform challenge rejection', () => {
    expect(classifyFailure(new Error('No supported JavaScript runtime could be found.')))
      .toMatchObject({ code: 'engine-unavailable', retryable: true });
    expect(classifyFailure(new Error('Failed to solve JavaScript challenge')))
      .toMatchObject({ code: 'challenge-required', retryable: true });
  });

  it('prefers a rejected HTTP request over the final no-formats error', () => {
    const error = new Error('Requested format is not available');
    expect(classifyFailure(error, 'WARNING: HTTP Error 403: Forbidden').code)
      .toBe('network-error');
  });

  it('classifies a platform IP block as a network restriction without exposing raw diagnostics', () => {
    expect(classifyFailure(new Error('Your IP address is blocked from accessing this post')))
      .toMatchObject({ code: 'network-error', retryable: true });
    expect(classifyFailure(new Error('Your IP address is blocked from accessing this post')).message)
      .not.toContain('IP address');
  });

  it('reports safe HTTP and challenge-runtime evidence without leaking request URLs', () => {
    const failure = classifyFailure(
      new Error('HTTP Error 403: Forbidden'),
      'Solving JS challenges using host\nRequest URL: https://cdn.example.test/video?sig=secret',
    );
    expect(failure.message).toContain('HTTP 403');
    expect(failure.message).toContain('host JavaScript challenge solver ran');
    expect(failure.message).toContain('platform token');
    expect(failure.message).toContain('Request host: cdn.example.test');
    expect(failure.message).not.toContain('secret');
  });

  it('distinguishes missing formats, unsupported URLs, and DRM', () => {
    expect(classifyFailure(new Error('Requested format is not available')).code)
      .toBe('format-unavailable');
    expect(classifyFailure(new Error('This video is unavailable'))).toMatchObject({
      code: 'format-unavailable', retryable: false,
    });
    expect(classifyFailure(new Error('Unsupported URL: https://example.test/')).code)
      .toBe('unsupported-site');
    expect(classifyFailure(new Error('Widevine DRM protected')).code)
      .toBe('drm-protected');
  });
});

describe('format selection', () => {
  const formats = [
    { format_id: 'video-only', ext: 'mp4', vcodec: 'avc1', acodec: 'none' },
    { format_id: 'audio-only', ext: 'm4a', vcodec: 'none', acodec: 'mp4a' },
    { format_id: 'combined', ext: 'webm', vcodec: 'vp9', acodec: 'opus' },
  ];

  it('shows only formats that can satisfy the selected output', () => {
    expect(formatsForOutput(formats, 'mp3').map((format) => format.format_id))
      .toEqual(['audio-only']);
    expect(formatsForOutput(formats, 'mp4').map((format) => format.format_id))
      .toEqual(['video-only', 'combined']);
    expect(formatsForOutput(formats, 'mp3').every((format) => format.acodec !== 'none')).toBe(true);
    expect(formatsForOutput(formats, 'mp4').every((format) => format.vcodec !== 'none')).toBe(true);
  });

  it('collapses duplicate video qualities and prefers an MP4 source with more bitrate data', () => {
    const qualities = formatsForOutput([
      { format_id: 'webm-1080', ext: 'webm', height: 1080, fps: 30, tbr: 6000, vcodec: 'vp9', acodec: 'none' },
      { format_id: 'mp4-1080-low', ext: 'mp4', height: 1080, fps: 30, tbr: 2200, vcodec: 'avc1', acodec: 'none' },
      { format_id: 'mp4-1080-best', ext: 'mp4', height: 1080, fps: 30, tbr: 4500, filesize: 8_000_000, vcodec: 'avc1', acodec: 'none' },
      { format_id: 'mp4-1080-60', ext: 'mp4', height: 1080, fps: 60, tbr: 5000, vcodec: 'avc1', acodec: 'none' },
      { format_id: 'mp4-720', ext: 'mp4', height: 720, vcodec: 'avc1', acodec: 'none' },
    ], 'mp4');

    expect(qualities.map((format) => format.format_id)).toEqual([
      'mp4-1080-60', 'mp4-1080-best', 'mp4-720',
    ]);
    expect(formatLabel(qualities[0]!, true, false, 'mp4')).toContain('60 fps');
    expect(formatLabel({ height: 144, resolution: '144p', format_note: '144p', ext: 'mp4' }, true, false, 'mp4'))
      .toBe('144p · Video · MP4');
  });

  it('shows one MP3 choice per resulting encoder bitrate', () => {
    const qualities = formatsForOutput([
      { format_id: 'unknown-m4a', ext: 'm4a', vcodec: 'none', acodec: 'mp4a' },
      { format_id: 'unknown-webm', ext: 'webm', vcodec: 'none', acodec: 'opus' },
      { format_id: 'source-130', ext: 'm4a', abr: 130, vcodec: 'none', acodec: 'mp4a' },
      { format_id: 'source-129', ext: 'webm', abr: 129, vcodec: 'none', acodec: 'opus' },
      { format_id: 'source-61', ext: 'm4a', abr: 61, vcodec: 'none', acodec: 'mp4a' },
      { format_id: 'source-49', ext: 'm4a', abr: 49, vcodec: 'none', acodec: 'mp4a' },
      { format_id: 'source-46', ext: 'webm', abr: 46, vcodec: 'none', acodec: 'opus' },
    ], 'mp3');

    expect(qualities.map((format) => format.format_id)).toEqual([
      'unknown-m4a', 'source-130', 'source-61', 'source-49', 'source-46',
    ]);
    expect(qualities.map((format) => formatLabel(format, false, true, 'mp3'))).toEqual([
      'Audio · M4A input · MP3 192 kbps',
      'Audio · 130 kbps · M4A input · MP3 160 kbps',
      'Audio · 61 kbps · M4A input · MP3 64 kbps',
      'Audio · 49 kbps · M4A input · MP3 56 kbps',
      'Audio · 46 kbps · WEBM input · MP3 48 kbps',
    ]);
  });

  it('collapses identical no-resolution video formats but keeps distinct provider notes', () => {
    const qualities = formatsForOutput([
      { format_id: 'muxed-a', ext: 'mp4', format_note: 'DASH video', vcodec: 'avc1', acodec: 'mp4a', tbr: 2000 },
      { format_id: 'muxed-b', ext: 'mp4', format_note: 'DASH video', vcodec: 'avc1', acodec: 'mp4a', tbr: 3000 },
      { format_id: 'progressive', ext: 'mp4', format_note: 'Progressive', vcodec: 'avc1', acodec: 'mp4a', tbr: 1800 },
    ], 'mp4');

    expect(qualities.map((format) => format.format_id)).toEqual(['muxed-b', 'progressive']);
  });

  it('falls back to muxed formats only when no audio-only source is available', () => {
    expect(formatsForOutput([formats[0]!, formats[2]!], 'mp3').map((format) => format.format_id))
      .toEqual(['combined']);
  });

  it('returns no options instead of inventing an output quality', () => {
    expect(formatsForOutput(formats, 'mp3').every((format) => format.acodec !== 'none')).toBe(true);
    expect(formatsForOutput([{ format_id: 'video-only', ext: 'mp4', vcodec: 'avc1', acodec: 'none' }], 'mp3'))
      .toEqual([]);
  });

  it('recognizes a direct media URL when yt-dlp omits the formats array', () => {
    const [format] = normalizeFormats({
      url: 'https://cdn.example.test/watch/asset.mp4?token=redacted',
      title: 'Asset',
    });
    expect(format).toBeDefined();
    expect(format!).toMatchObject({ format_id: 'best', ext: 'mp4', direct: true });
    expect(formatsForOutput([format!], 'mp4')).toHaveLength(1);
    expect(formatsForOutput([format!], 'mp3')).toHaveLength(1);
  });

  it('selects a small video rendition for hover preview and rejects non-web URLs', () => {
    expect(findPreviewUrl({ formats: [
      { url: 'https://cdn.example.test/large.mp4', ext: 'mp4', height: 1080, vcodec: 'avc1' },
      { url: 'https://cdn.example.test/audio.m4a', ext: 'm4a', acodec: 'mp4a', vcodec: 'none' },
      { url: 'https://cdn.example.test/adaptive.m3u8', ext: 'mp4', protocol: 'm3u8_native', height: 240, vcodec: 'avc1' },
      { url: 'https://cdn.example.test/small.mp4', ext: 'mp4', height: 360, vcodec: 'avc1' },
    ] })).toBe('https://cdn.example.test/small.mp4');
    expect(findPreviewUrl({ url: 'data:video/mp4;base64,AAAA', ext: 'mp4' })).toBeUndefined();
  });
});

describe('download output options', () => {
  it('merges a video-only choice with audio and produces MP4', () => {
    expect(buildDownloadOptions('mp4', {
      id: 'video-1080', hasVideo: true, hasAudio: false,
    })).toMatchObject({
      format: 'video-1080+bestaudio[ext=m4a]/video-1080+bestaudio/best[ext=mp4]',
      merge_output_format: 'mp4',
      recodevideo: 'mp4',
    });
  });

  it('preserves MP4 video streams without transcoding and converts other containers', () => {
    const mp4Options = buildDownloadOptions('mp4', {
      id: 'video-720', ext: 'mp4', hasVideo: true, hasAudio: false,
    });
    expect(mp4Options).toMatchObject({
      format: 'video-720+bestaudio[ext=m4a]/video-720+bestaudio/best[ext=mp4]',
      merge_output_format: 'mp4',
    });
    expect(mp4Options).not.toHaveProperty('recodevideo');

    expect(buildDownloadOptions('mp4', {
      id: 'video-720-webm', ext: 'webm', hasVideo: true, hasAudio: false,
    })).toMatchObject({ recodevideo: 'mp4' });
  });

  it('extracts MP3 from the selected audio format and preserves direct format ids', () => {
    expect(buildDownloadOptions('mp3', {
      id: 'audio-128', hasVideo: false, hasAudio: true,
    })).toMatchObject({
      format: 'audio-128',
      postprocessors: [{ key: 'FFmpegExtractAudio', preferredcodec: 'mp3', preferredquality: '192' }],
    });
    expect(buildDownloadOptions('mp4', {
      id: 'direct-asset', hasVideo: true, hasAudio: true, direct: true,
    })).toMatchObject({ format: 'direct-asset', recodevideo: 'mp4' });
  });

  it('caps MP3 encoding quality to the selected source bitrate instead of upsampling it', () => {
    expect(buildDownloadOptions('mp3', {
      id: 'audio-63', hasVideo: false, hasAudio: true, sourceBitrateKbps: 63,
    })).toMatchObject({
      postprocessors: [{ key: 'FFmpegExtractAudio', preferredcodec: 'mp3', preferredquality: '64' }],
    });
  });
});

describe('format labels', () => {
  it('shows known and approximate file sizes in the quality menu', () => {
    expect(formatLabel({ height: 1080, ext: 'mp4', filesize: 12_500_000 }, true, true))
      .toContain('~12.5 MB');
    expect(formatLabel({ height: 720, ext: 'webm', filesize_approx: 1_250_000 }, true, true))
      .toContain('~1.3 MB');
  });

  it('labels MP3 choices as audio sources instead of video output qualities', () => {
    expect(formatLabel({ ext: 'm4a', abr: 128 }, false, true, 'mp3'))
      .toBe('Audio · 128 kbps · M4A input · MP3 128 kbps');
    expect(formatLabel({ ext: 'mp4', height: 720 }, true, true, 'mp3'))
      .toBe('Audio · from 720p video · MP4 input · MP3 192 kbps');
  });
});
