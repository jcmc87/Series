'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const env = process.env;

const paths = {
  ROOT,
  DATA_DIR: env.SERIES_DATA_DIR ? path.resolve(env.SERIES_DATA_DIR) : path.join(ROOT, 'data'),
  CACHE_DIR: env.SERIES_CACHE_DIR ? path.resolve(env.SERIES_CACHE_DIR) : path.join(ROOT, 'cache'),
  LOG_DIR: env.SERIES_LOG_DIR ? path.resolve(env.SERIES_LOG_DIR) : path.join(ROOT, 'logs'),
  PUBLIC_DIR: path.join(ROOT, 'public')
};

paths.HLS_DIR = path.join(paths.CACHE_DIR, 'hls');
paths.THUMB_DIR = path.join(paths.CACHE_DIR, 'thumbs');
paths.COVER_DIR = path.join(paths.CACHE_DIR, 'covers');
paths.SUB_DIR = path.join(paths.CACHE_DIR, 'subs');
paths.PREPARED_DIR = path.join(paths.CACHE_DIR, 'prepared');
paths.TEST_DIR = path.join(paths.CACHE_DIR, 'test');
paths.TMDB_DIR = path.join(paths.CACHE_DIR, 'tmdb');

for (const d of [paths.DATA_DIR, paths.CACHE_DIR, paths.LOG_DIR, paths.THUMB_DIR, paths.COVER_DIR,
  paths.SUB_DIR, paths.PREPARED_DIR, paths.TEST_DIR, paths.TMDB_DIR]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* se reporta luego */ }
}

const VIDEO_EXTENSIONS = ['mkv', 'mp4', 'm4v', 'mov', 'avi', 'webm', 'ts', 'wmv', 'mpg', 'mpeg'];

const DEFAULT_SETTINGS = {
  port: 8080,
  libraries: [],
  extensions: VIDEO_EXTENSIONS,
  autoScan: true,
  autoNextSeconds: 10,
  uiMode: 'auto',
  tmdb: { enabled: false, apiKey: '', language: 'es-MX' },
  transcode: {
    maxSessions: 3,
    hwAccel: 'auto', // auto | off | nvenc | qsv | amf
    tv: { maxHeight: 1080, maxBitrateK: 8000 },
    pc: { maxHeight: 1080, maxBitrateK: 8000 },
    mobile: { maxHeight: 720, maxBitrateK: 3500 }
  },
  adminPinHash: '',
  remote: { enabled: false, passwordHash: '', tunnel: 'cloudflared', secret: '' }
};

module.exports = { paths, VIDEO_EXTENSIONS, DEFAULT_SETTINGS };
