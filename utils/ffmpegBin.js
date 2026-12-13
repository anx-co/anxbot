'use strict';

function resolveFfmpegPath() {
  return process.env.FFMPEG_PATH || 'ffmpeg';
}

function resolveFfprobePath() {
  if (process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
  return resolveFfmpegPath().replace(/ffmpeg(\.exe)?$/i, (_, ext) => `ffprobe${ext || ''}`);
}

module.exports = { resolveFfmpegPath, resolveFfprobePath };
