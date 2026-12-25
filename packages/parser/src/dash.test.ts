import { describe, expect, it } from 'vitest';
import { parseDashManifest, parseManifest } from './index.js';

describe('parseDashManifest', () => {
  it('parses variants, audio renditions, and SegmentTimeline segments', () => {
    const mpd = `<?xml version="1.0" encoding="utf-8"?>
      <MPD type="static" mediaPresentationDuration="PT12S">
        <Period>
          <AdaptationSet contentType="video" mimeType="video/mp4">
            <SegmentTemplate timescale="1000" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg-$Time$.m4s">
              <SegmentTimeline>
                <S t="0" d="4000" r="2" />
              </SegmentTimeline>
            </SegmentTemplate>
            <Representation id="720p" bandwidth="1800000" width="1280" height="720" codecs="avc1.4d401f" />
            <Representation id="1080p" bandwidth="4200000" width="1920" height="1080" codecs="avc1.640028" />
          </AdaptationSet>
          <AdaptationSet id="aud" contentType="audio" mimeType="audio/mp4" lang="en">
            <Representation id="aac-128" bandwidth="128000" codecs="mp4a.40.2" />
          </AdaptationSet>
        </Period>
      </MPD>`;

    const parsed = parseDashManifest(mpd, 'https://cdn.example.com/dash/manifest.mpd');

    expect(parsed.protocol).toBe('dash');
    expect(parsed.isLive).toBe(false);
    expect(parsed.totalDuration).toBe(12);
    expect(parsed.variants[0]?.id).toBe('1080p');
    expect(parsed.audioRenditions[0]?.language).toBe('en');
    expect(parsed.segments).toHaveLength(3);
    expect(parsed.segments[1]).toEqual({
      index: 1,
      url: 'https://cdn.example.com/dash/1080p/seg-4000.m4s',
      duration: 4,
      initSegmentUrl: 'https://cdn.example.com/dash/1080p/init.mp4',
    });

    const auto = parseManifest(mpd, 'https://cdn.example.com/dash/stream');
    expect(auto.protocol).toBe('dash');
  });
});
